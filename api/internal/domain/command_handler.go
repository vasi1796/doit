package domain

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/vasi1796/doit/internal/eventstore"
	"github.com/vasi1796/doit/internal/hlc"
)

// EventStore is the interface the domain needs from the event store.
type EventStore interface {
	LoadByAggregate(ctx context.Context, aggregateID uuid.UUID) ([]eventstore.Event, error)
	AppendTx(ctx context.Context, tx pgx.Tx, events []eventstore.Event) error
	InsertOutbox(ctx context.Context, tx pgx.Tx, events []eventstore.Event) error
}

// TxBeginner starts database transactions.
type TxBeginner interface {
	Begin(ctx context.Context) (pgx.Tx, error)
}

// CommandHandler orchestrates the load-validate-append cycle for all commands.
// Projections are no longer called inline — events flow through the outbox
// to RabbitMQ where workers project them asynchronously.
type CommandHandler struct {
	store EventStore
	pool  TxBeginner
	clock *hlc.Clock
}

func NewCommandHandler(store EventStore, pool TxBeginner, clock *hlc.Clock) *CommandHandler {
	return &CommandHandler{store: store, pool: pool, clock: clock}
}

type syncEventKey struct{}

// WithSyncEventID binds a retried operation to the first event of its atomic
// append. The events primary key arbitrates even simultaneous deliveries.
func WithSyncEventID(ctx context.Context, id uuid.UUID) context.Context {
	return context.WithValue(ctx, syncEventKey{}, id)
}

// appendWithOutbox atomically appends events and creates outbox rows in a single transaction.
func (h *CommandHandler) appendWithOutbox(ctx context.Context, events []eventstore.Event) error {
	return h.appendWithListCheck(ctx, events, nil)
}

func (h *CommandHandler) appendWithListCheck(ctx context.Context, events []eventstore.Event, destination *uuid.UUID) error {
	if len(events) == 0 {
		return eventstore.ErrNoEvents
	}
	if id, ok := ctx.Value(syncEventKey{}).(uuid.UUID); ok {
		events[0].ID = id
	}
	tx, err := h.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("beginning transaction: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	// Check the event stream under the same user lock as the append. A list
	// can be created or deleted before its projection catches up.
	if destination != nil {
		active, err := eventstore.ActiveReferencesTx(ctx, tx, events[0].UserID, []uuid.UUID{*destination})
		if err != nil {
			return fmt.Errorf("checking task destination: %w", err)
		}
		if active[*destination] != eventstore.AggregateTypeList {
			return ErrListNotFound
		}
	}
	if err := h.appendInTx(ctx, tx, events); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (h *CommandHandler) appendInTx(ctx context.Context, tx pgx.Tx, events []eventstore.Event) error {
	if err := h.store.AppendTx(ctx, tx, events); err != nil {
		if errors.Is(err, eventstore.ErrVersionConflict) {
			return ErrVersionConflict
		}
		return err
	}
	if err := h.store.InsertOutbox(ctx, tx, events); err != nil {
		return fmt.Errorf("inserting outbox: %w", err)
	}
	return nil
}

func (h *CommandHandler) CreateTask(ctx context.Context, cmd CreateTask) error {
	agg := NewTaskAggregate()
	events, err := agg.HandleCreate(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

// CreateNextOccurrence copies only references that still belong to the user.
// Deleting a list or label does not rewrite the original task's history.
func (h *CommandHandler) CreateNextOccurrence(ctx context.Context, cmd CreateTask) error {
	if cmd.ListID == nil && len(cmd.Labels) == 0 {
		return h.CreateTask(ctx, cmd)
	}
	tx, err := h.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("beginning next occurrence: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	ids := append([]uuid.UUID(nil), cmd.Labels...)
	if cmd.ListID != nil {
		ids = append(ids, *cmd.ListID)
	}
	active, err := eventstore.ActiveReferencesTx(ctx, tx, cmd.UserID, ids)
	if err != nil {
		return fmt.Errorf("checking next occurrence references: %w", err)
	}
	if cmd.ListID != nil && active[*cmd.ListID] != eventstore.AggregateTypeList {
		cmd.ListID = nil
	}
	labels := cmd.Labels
	cmd.Labels = nil
	for _, id := range labels {
		if active[id] == eventstore.AggregateTypeLabel {
			cmd.Labels = append(cmd.Labels, id)
		}
	}
	events, err := NewTaskAggregate().HandleCreate(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	if err := h.appendInTx(ctx, tx, events); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (h *CommandHandler) CompleteTask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd CompleteTask) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleComplete(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) UncompleteTask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd UncompleteTask) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleUncomplete(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) DeleteTask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd DeleteTask) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleDelete(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) RestoreTask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd RestoreTask) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleRestore(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) MoveTask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd MoveTask) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleMove(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithListCheck(ctx, events, cmd.ListID)
}

func (h *CommandHandler) ReorderTask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd ReorderTask) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleReorder(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) UpdateTaskDescription(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd UpdateTaskDescription) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleUpdateDescription(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) UpdateTaskTitle(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd UpdateTaskTitle) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleUpdateTitle(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) UpdateTaskPriority(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd UpdateTaskPriority) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleUpdatePriority(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) UpdateTaskDueDate(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd UpdateTaskDueDate) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleUpdateDueDate(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) UpdateTaskDueTime(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd UpdateTaskDueTime) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleUpdateDueTime(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) UpdateTaskRecurrence(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd UpdateTaskRecurrence) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleUpdateRecurrence(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) AddLabel(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd AddLabel) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleAddLabel(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) RemoveLabel(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd RemoveLabel) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleRemoveLabel(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) CreateSubtask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd CreateSubtask) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleCreateSubtask(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) UpdateSubtaskTitle(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd UpdateSubtaskTitle) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleUpdateSubtaskTitle(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) CompleteSubtask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd CompleteSubtask) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleCompleteSubtask(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) UncompleteSubtask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd UncompleteSubtask) error {
	agg, err := h.loadTaskAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleUncompleteSubtask(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) CreateList(ctx context.Context, cmd CreateList) error {
	agg := NewListAggregate()
	events, err := agg.HandleCreate(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) DeleteList(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd DeleteList) error {
	agg, err := h.loadListAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleDelete(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

// UpdateList validates every changed field before appending any events, and
// appends them in one transaction — a partially-applied edit can never be
// retried into duplicate events.
func (h *CommandHandler) UpdateList(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd UpdateList) error {
	agg, err := h.loadListAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	var events []eventstore.Event
	if cmd.Name != nil {
		evs, err := agg.HandleUpdateName(UpdateListName{Name: *cmd.Name}, h.clock.Now())
		if err != nil {
			return err
		}
		events = append(events, evs...)
	}
	if cmd.Colour != nil {
		evs, err := agg.HandleUpdateColour(UpdateListColour{Colour: *cmd.Colour}, h.clock.Now())
		if err != nil {
			return err
		}
		events = append(events, evs...)
	}
	if cmd.Position != nil {
		evs, err := agg.HandleReorder(ReorderList{Position: *cmd.Position}, h.clock.Now())
		if err != nil {
			return err
		}
		events = append(events, evs...)
	}
	if len(events) == 0 {
		return nil
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) CreateLabel(ctx context.Context, cmd CreateLabel) error {
	agg := NewLabelAggregate()
	events, err := agg.HandleCreate(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

func (h *CommandHandler) DeleteLabel(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd DeleteLabel) error {
	agg, err := h.loadLabelAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	events, err := agg.HandleDelete(cmd, h.clock.Now())
	if err != nil {
		return err
	}
	return h.appendWithOutbox(ctx, events)
}

// UpdateLabel mirrors UpdateList: all-or-nothing across the changed fields.
func (h *CommandHandler) UpdateLabel(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd UpdateLabel) error {
	agg, err := h.loadLabelAggregate(ctx, aggregateID, userID)
	if err != nil {
		return err
	}
	var events []eventstore.Event
	if cmd.Name != nil {
		evs, err := agg.HandleUpdateName(UpdateLabelName{Name: *cmd.Name}, h.clock.Now())
		if err != nil {
			return err
		}
		events = append(events, evs...)
	}
	if cmd.Colour != nil {
		evs, err := agg.HandleUpdateColour(UpdateLabelColour{Colour: *cmd.Colour}, h.clock.Now())
		if err != nil {
			return err
		}
		events = append(events, evs...)
	}
	if cmd.Position != nil {
		evs, err := agg.HandleReorder(ReorderLabel{Position: *cmd.Position}, h.clock.Now())
		if err != nil {
			return err
		}
		events = append(events, evs...)
	}
	if len(events) == 0 {
		return nil
	}
	return h.appendWithOutbox(ctx, events)
}

// Aggregate loaders

// aggregate is the common interface shared by TaskAggregate, ListAggregate,
// and LabelAggregate, enabling the generic loadAggregate helper.
type aggregate interface {
	Apply(e eventstore.Event)
	UserID() uuid.UUID
}

// loadAggregate is a generic helper that loads events for an aggregate,
// replays them, and verifies user ownership. All three typed loaders delegate
// to this function.
func loadAggregate[T aggregate](ctx context.Context, h *CommandHandler, id, userID uuid.UUID, newFn func() T, notFoundErr error) (T, error) {
	stored, err := h.store.LoadByAggregate(ctx, id)
	if err != nil {
		var zero T
		return zero, err
	}
	if len(stored) == 0 {
		var zero T
		return zero, notFoundErr
	}
	agg := newFn()
	for _, e := range stored {
		agg.Apply(e)
	}
	if agg.UserID() != userID {
		var zero T
		return zero, notFoundErr
	}
	return agg, nil
}

func (h *CommandHandler) loadTaskAggregate(ctx context.Context, id uuid.UUID, userID uuid.UUID) (*TaskAggregate, error) {
	return loadAggregate(ctx, h, id, userID, NewTaskAggregate, ErrTaskNotFound)
}

func (h *CommandHandler) loadListAggregate(ctx context.Context, id uuid.UUID, userID uuid.UUID) (*ListAggregate, error) {
	return loadAggregate(ctx, h, id, userID, NewListAggregate, ErrListNotFound)
}

func (h *CommandHandler) loadLabelAggregate(ctx context.Context, id uuid.UUID, userID uuid.UUID) (*LabelAggregate, error) {
	return loadAggregate(ctx, h, id, userID, NewLabelAggregate, ErrLabelNotFound)
}

// UpdateTask loads once and appends the entire patch and outbox together.
// The aggregate assigns consecutive versions as the fields are validated.
func (h *CommandHandler) UpdateTask(ctx context.Context, id, userID uuid.UUID, cmd UpdateTask) error {
	if cmd == (UpdateTask{}) {
		return nil
	}
	agg, err := h.loadTaskAggregate(ctx, id, userID)
	if err != nil {
		return err
	}
	var events []eventstore.Event
	if cmd.Title != nil {
		part, err := agg.HandleUpdateTitle(*cmd.Title, h.clock.Now())
		if err != nil {
			return err
		}
		events = append(events, part...)
	}
	if cmd.Description != nil {
		part, err := agg.HandleUpdateDescription(*cmd.Description, h.clock.Now())
		if err != nil {
			return err
		}
		events = append(events, part...)
	}
	if cmd.Priority != nil {
		part, err := agg.HandleUpdatePriority(*cmd.Priority, h.clock.Now())
		if err != nil {
			return err
		}
		events = append(events, part...)
	}
	if cmd.DueDate != nil {
		part, err := agg.HandleUpdateDueDate(*cmd.DueDate, h.clock.Now())
		if err != nil {
			return err
		}
		events = append(events, part...)
	}
	if cmd.DueTime != nil {
		part, err := agg.HandleUpdateDueTime(*cmd.DueTime, h.clock.Now())
		if err != nil {
			return err
		}
		events = append(events, part...)
	}
	if cmd.Recurrence != nil {
		part, err := agg.HandleUpdateRecurrence(*cmd.Recurrence, h.clock.Now())
		if err != nil {
			return err
		}
		events = append(events, part...)
	}
	var destination *uuid.UUID
	if cmd.Move != nil {
		destination = cmd.Move.ListID
		part, err := agg.HandleMove(*cmd.Move, h.clock.Now())
		if err != nil {
			return err
		}
		events = append(events, part...)
	}
	if cmd.Reorder != nil {
		part, err := agg.HandleReorder(*cmd.Reorder, h.clock.Now())
		if err != nil {
			return err
		}
		events = append(events, part...)
	}
	return h.appendWithListCheck(ctx, events, destination)
}
