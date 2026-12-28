//go:build integration

package integration_test

import (
	"bytes"
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/vasi1796/doit/internal/broker"
	"github.com/vasi1796/doit/internal/domain"
	"github.com/vasi1796/doit/internal/eventstore"
	"github.com/vasi1796/doit/internal/recurring"
)

func TestCreateTaskFlow(t *testing.T) {
	// Full pipeline: CommandHandler → event store + outbox → outbox poller →
	// RabbitMQ → projection worker → task appears in read model.
	h := setupHarness(t)
	ctx := context.Background()

	taskID := uuid.New()
	dueDate := time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC)
	dueTime := "14:30"

	// 1. Create task via CommandHandler (writes events + outbox atomically)
	err := h.cmdHandler.CreateTask(ctx, domain.CreateTask{
		TaskID:   taskID,
		UserID:   h.userID,
		Title:    "Buy groceries",
		Priority: domain.PriorityMedium,
		DueDate:  &dueDate,
		DueTime:  &dueTime,
		Position: "a",
	})
	if err != nil {
		t.Fatalf("CreateTask: %v", err)
	}

	// 2. Verify events were stored
	events, err := h.store.LoadByAggregate(ctx, taskID)
	if err != nil {
		t.Fatalf("LoadByAggregate: %v", err)
	}
	if len(events) != 1 {
		t.Fatalf("expected 1 event, got %d", len(events))
	}
	if events[0].EventType != "TaskCreated" {
		t.Errorf("expected TaskCreated, got %s", events[0].EventType)
	}

	// 3. Flush outbox → publishes to RabbitMQ
	h.flushOutbox(t)

	// 4. Drain projections queue → projector updates read model
	projected := h.drainProjections(t)
	if projected != 1 {
		t.Fatalf("expected 1 projected event, got %d", projected)
	}

	// 5. Verify task appears in read model
	var title string
	var priority int
	var readDueDate *time.Time
	var readDueTime *string
	var isCompleted bool
	var isDeleted bool
	err = h.pool.QueryRow(ctx,
		`SELECT title, priority, due_date, due_time, is_completed, is_deleted FROM tasks WHERE id = $1 AND user_id = $2`,
		taskID, h.userID,
	).Scan(&title, &priority, &readDueDate, &readDueTime, &isCompleted, &isDeleted)
	if err != nil {
		t.Fatalf("reading task from read model: %v", err)
	}

	if title != "Buy groceries" {
		t.Errorf("title = %q, want %q", title, "Buy groceries")
	}
	if priority != int(domain.PriorityMedium) {
		t.Errorf("priority = %d, want %d", priority, domain.PriorityMedium)
	}
	if readDueDate == nil || readDueDate.Format("2006-01-02") != "2026-04-01" {
		t.Errorf("due_date = %v, want 2026-04-01", readDueDate)
	}
	if readDueTime == nil || (*readDueTime)[:5] != dueTime {
		got := "<nil>"
		if readDueTime != nil {
			got = *readDueTime
		}
		t.Errorf("due_time = %s, want %s", got, dueTime)
	}
	if isCompleted {
		t.Error("expected is_completed = false")
	}
	if isDeleted {
		t.Error("expected is_deleted = false")
	}
}

func TestRecurringTaskFlow(t *testing.T) {
	// Full pipeline: Create recurring task with labels → complete it →
	// outbox → RabbitMQ → recurring worker creates next occurrence →
	// outbox → RabbitMQ → projection worker updates read model →
	// next task has recurrence_rule + labels.
	h := setupHarness(t)
	ctx := context.Background()

	// Setup: create a label first
	labelID := uuid.New()
	err := h.cmdHandler.CreateLabel(ctx, domain.CreateLabel{
		LabelID: labelID,
		UserID:  h.userID,
		Name:    "Errands",
		Colour:  "#ff9500",
	})
	if err != nil {
		t.Fatalf("CreateLabel: %v", err)
	}

	// 1. Create a recurring task with a label
	taskID := uuid.New()
	dueDate := time.Date(2026, 3, 21, 0, 0, 0, 0, time.UTC)

	err = h.cmdHandler.CreateTask(ctx, domain.CreateTask{
		TaskID:   taskID,
		UserID:   h.userID,
		Title:    "Water plants",
		Priority: domain.PriorityLow,
		DueDate:  &dueDate,
		Position: "a",
	})
	if err != nil {
		t.Fatalf("CreateTask: %v", err)
	}

	// Set recurrence rule
	err = h.cmdHandler.UpdateTask(ctx, taskID, h.userID, domain.UpdateTask{
		Recurrence: &domain.UpdateTaskRecurrence{RecurrenceRule: domain.RecurrenceWeekly},
	})
	if err != nil {
		t.Fatalf("setting task recurrence: %v", err)
	}

	// Add label to task
	err = h.cmdHandler.AddLabel(ctx, taskID, h.userID, domain.AddLabel{LabelID: labelID})
	if err != nil {
		t.Fatalf("AddLabel: %v", err)
	}

	// Flush and project the creation events so read models are current
	h.flushOutbox(t)
	h.drainProjections(t)

	// Also drain recurring queue for creation events (they won't match TaskCompleted)
	h.drainRecurring(t)

	// 2. Complete the task
	err = h.cmdHandler.CompleteTask(ctx, taskID, h.userID, domain.CompleteTask{
		CompletedAt: time.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("CompleteTask: %v", err)
	}

	// 3. Flush outbox → publishes TaskCompleted to RabbitMQ
	h.flushOutbox(t)

	// 4. Drain recurring queue → worker creates next occurrence via CommandHandler
	//    (this also writes new events + outbox rows)
	recurring := h.drainRecurring(t)
	if recurring != 1 {
		t.Fatalf("expected 1 recurring event processed, got %d", recurring)
	}

	// 5. Flush outbox again → new task's events get published
	h.flushOutbox(t)

	// 6. Drain projections → all events (completion + new task creation) projected
	h.drainProjections(t)

	// 7. Verify: the original task is completed
	var isCompleted bool
	err = h.pool.QueryRow(ctx,
		`SELECT is_completed FROM tasks WHERE id = $1 AND user_id = $2`,
		taskID, h.userID,
	).Scan(&isCompleted)
	if err != nil {
		t.Fatalf("reading original task: %v", err)
	}
	if !isCompleted {
		t.Error("original task should be completed")
	}

	// 8. Verify: a new task exists with the next due date, recurrence rule, and label
	var newTaskID uuid.UUID
	var newTitle string
	var newDueDate *time.Time
	var newRecurrence *string
	err = h.pool.QueryRow(ctx,
		`SELECT id, title, due_date, recurrence_rule FROM tasks
		 WHERE user_id = $1 AND id != $2 AND is_completed = false AND is_deleted = false`,
		h.userID, taskID,
	).Scan(&newTaskID, &newTitle, &newDueDate, &newRecurrence)
	if err != nil {
		t.Fatalf("reading new recurring task: %v", err)
	}

	if newTitle != "Water plants" {
		t.Errorf("new task title = %q, want %q", newTitle, "Water plants")
	}

	expectedNextDue := time.Date(2026, 3, 28, 0, 0, 0, 0, time.UTC)
	if newDueDate == nil || newDueDate.Format("2006-01-02") != expectedNextDue.Format("2006-01-02") {
		t.Errorf("new task due_date = %v, want %s", newDueDate, expectedNextDue.Format("2006-01-02"))
	}

	if newRecurrence == nil || *newRecurrence != string(domain.RecurrenceWeekly) {
		t.Errorf("new task recurrence_rule = %v, want %q", newRecurrence, domain.RecurrenceWeekly)
	}

	// Verify labels were copied
	var labelCount int
	err = h.pool.QueryRow(ctx,
		`SELECT COUNT(*) FROM task_labels WHERE task_id = $1`,
		newTaskID,
	).Scan(&labelCount)
	if err != nil {
		t.Fatalf("counting labels on new task: %v", err)
	}
	if labelCount != 1 {
		t.Errorf("new task has %d labels, want 1", labelCount)
	}

	var foundLabelID uuid.UUID
	err = h.pool.QueryRow(ctx,
		`SELECT label_id FROM task_labels WHERE task_id = $1`,
		newTaskID,
	).Scan(&foundLabelID)
	if err != nil {
		t.Fatalf("reading label on new task: %v", err)
	}
	if foundLabelID != labelID {
		t.Errorf("label_id = %s, want %s", foundLabelID, labelID)
	}
}

func TestRecurringRedeliveryIdempotent(t *testing.T) {
	// A TaskCompleted message redelivered by RabbitMQ must not create a second
	// next occurrence: the deterministic task ID replays into the same
	// aggregate and the event store rejects the duplicate.
	h := setupHarness(t)
	ctx := context.Background()

	taskID := uuid.New()
	dueDate := time.Date(2026, 5, 4, 0, 0, 0, 0, time.UTC)

	err := h.cmdHandler.CreateTask(ctx, domain.CreateTask{
		TaskID:         taskID,
		UserID:         h.userID,
		Title:          "Take out bins",
		Priority:       domain.PriorityLow,
		DueDate:        &dueDate,
		Position:       "a",
		RecurrenceRule: domain.RecurrenceDaily,
	})
	if err != nil {
		t.Fatalf("CreateTask: %v", err)
	}

	err = h.cmdHandler.CompleteTask(ctx, taskID, h.userID, domain.CompleteTask{
		CompletedAt: time.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("CompleteTask: %v", err)
	}

	h.flushOutbox(t)

	// Drain the recurring queue, capturing the TaskCompleted message so it can
	// be redelivered below.
	var completed broker.EventMessage
	h.drainQueue(t, broker.QueueRecurring, func(em broker.EventMessage) error {
		if em.EventType != string(eventstore.EventTaskCompleted) {
			return nil
		}
		completed = em
		return recurring.Handle(ctx, h.store, h.cmdHandler, em, h.logger)
	})
	if completed.EventID == uuid.Nil {
		t.Fatal("no TaskCompleted message consumed")
	}

	nextID := recurring.NextTaskID(completed.EventID)
	first, err := h.store.LoadByAggregate(ctx, nextID)
	if err != nil {
		t.Fatalf("loading next occurrence: %v", err)
	}
	if len(first) == 0 {
		t.Fatal("next occurrence was not created")
	}

	// Simulate at-least-once redelivery of the same message.
	if err := recurring.Handle(ctx, h.store, h.cmdHandler, completed, h.logger); err != nil {
		t.Fatalf("redelivery should be acknowledged as processed, got: %v", err)
	}

	second, err := h.store.LoadByAggregate(ctx, nextID)
	if err != nil {
		t.Fatalf("reloading next occurrence: %v", err)
	}
	if len(second) != len(first) {
		t.Errorf("redelivery appended events: %d, want %d", len(second), len(first))
	}
}

func TestRecompletePreservesNextOccurrence(t *testing.T) {
	h := setupHarness(t)
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	id := uuid.New()
	due := time.Date(2027, 1, 4, 0, 0, 0, 0, time.UTC)
	must(h.cmdHandler.CreateTask(ctx, domain.CreateTask{
		TaskID: id, UserID: h.userID, Title: "Report", Position: "a",
		DueDate: &due, RecurrenceRule: domain.RecurrenceWeekly,
	}))
	complete := func(task uuid.UUID) {
		t.Helper()
		must(h.cmdHandler.CompleteTask(ctx, task, h.userID, domain.CompleteTask{CompletedAt: time.Now().UTC()}))
		h.flushOutbox(t)
		h.drainRecurring(t)
		h.flushOutbox(t)
		h.drainProjections(t)
	}
	complete(id)
	var next uuid.UUID
	must(h.pool.QueryRow(ctx, `SELECT id FROM tasks WHERE user_id=$1 AND NOT is_completed`, h.userID).Scan(&next))
	must(h.cmdHandler.UpdateTask(ctx, next, h.userID, domain.UpdateTask{Title: &domain.UpdateTaskTitle{Title: "Edited"}}))
	must(h.cmdHandler.UncompleteTask(ctx, id, h.userID, domain.UncompleteTask{}))
	complete(id)
	var count, edited int
	must(h.pool.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE id=$2 AND title='Edited')
		FROM tasks WHERE user_id=$1 AND NOT is_completed`, h.userID, next).Scan(&count, &edited))
	if count != 1 || edited != 1 {
		t.Fatalf("got %d active tasks, %d edited, want only the edited successor", count, edited)
	}
	complete(next)
	must(h.pool.QueryRow(ctx, `SELECT count(*) FROM tasks WHERE user_id=$1 AND due_date=$2 AND NOT is_completed`,
		h.userID, due.AddDate(0, 0, 14)).Scan(&count))
	if count != 1 {
		t.Fatalf("following week has %d tasks, want one", count)
	}
}

func TestRecurringAfterListAndLabelDeletion(t *testing.T) {
	h := setupHarness(t)
	ctx := context.Background()
	id, list, keep, drop := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	now := time.Now().UTC()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(h.cmdHandler.CreateList(ctx, domain.CreateList{UserID: h.userID, ListID: list, Name: "Project", Position: "a"}))
	for i, label := range []uuid.UUID{keep, drop} {
		must(h.cmdHandler.CreateLabel(ctx, domain.CreateLabel{UserID: h.userID, LabelID: label, Name: []string{"Keep", "Drop"}[i], Position: "a"}))
	}
	must(h.cmdHandler.CreateTask(ctx, domain.CreateTask{UserID: h.userID, TaskID: id, ListID: &list, Labels: []uuid.UUID{keep, drop}, Title: "Weekly", Position: "a", DueDate: &now, RecurrenceRule: domain.RecurrenceWeekly}))
	must(h.cmdHandler.DeleteList(ctx, list, h.userID, domain.DeleteList{DeletedAt: now}))
	must(h.cmdHandler.DeleteLabel(ctx, drop, h.userID, domain.DeleteLabel{DeletedAt: now}))
	must(h.cmdHandler.CompleteTask(ctx, id, h.userID, domain.CompleteTask{CompletedAt: now}))

	// Run the recurrence worker before projecting any of the above events.
	h.flushOutbox(t)
	h.drainRecurring(t)
	h.flushOutbox(t)
	h.drainProjections(t)
	var next uuid.UUID
	must(h.pool.QueryRow(ctx, `SELECT id FROM tasks WHERE user_id=$1 AND id<>$2 AND list_id IS NULL AND NOT is_completed`, h.userID, id).Scan(&next))
	events, err := h.store.LoadByAggregate(ctx, next)
	must(err)
	agg := domain.NewTaskAggregate()
	for _, e := range events {
		agg.Apply(e)
	}
	if agg.ListID() != nil || len(agg.Labels()) != 1 || agg.Labels()[0] != keep {
		t.Fatal("next occurrence should be in Inbox with only the active label")
	}
}

type interruptedOutbox struct {
	domain.EventStore
	err error
}

func (s interruptedOutbox) InsertOutbox(ctx context.Context, tx pgx.Tx, events []eventstore.Event) error {
	if err := s.EventStore.InsertOutbox(ctx, tx, events[:1]); err != nil {
		return err
	}
	return s.err
}

func TestTaskPatchRetryAfterOutboxFailure(t *testing.T) {
	h := setupHarness(t)
	ctx := t.Context()
	id := uuid.New()
	if err := h.cmdHandler.CreateTask(ctx, domain.CreateTask{
		TaskID: id, UserID: h.userID, Title: "Draft", Position: "a",
	}); err != nil {
		t.Fatal(err)
	}

	firstID := uuid.New()
	ctx = domain.WithSyncEventID(ctx, firstID)
	date := time.Date(2026, 4, 15, 0, 0, 0, 0, time.UTC)
	dueTime := "09:30"
	patch := domain.UpdateTask{
		Title:       &domain.UpdateTaskTitle{Title: "Edited"},
		Description: &domain.UpdateTaskDescription{Description: "Notes"},
		Priority:    &domain.UpdateTaskPriority{Priority: domain.PriorityHigh},
		DueDate:     &domain.UpdateTaskDueDate{DueDate: &date},
		DueTime:     &domain.UpdateTaskDueTime{DueTime: &dueTime},
		Recurrence:  &domain.UpdateTaskRecurrence{RecurrenceRule: domain.RecurrenceWeekly},
		Reorder:     &domain.ReorderTask{Position: "b"},
	}

	// Interrupt the write after the first outbox row. Retrying with the same
	// event ID must succeed without leaving any part of the first attempt.
	interruption := errors.New("outbox interrupted")
	broken := domain.NewCommandHandler(interruptedOutbox{h.store, interruption}, h.pool, h.clock)
	if err := broken.UpdateTask(ctx, id, h.userID, patch); !errors.Is(err, interruption) {
		t.Fatalf("first update returned %v, want the outbox interruption", err)
	}
	if err := h.cmdHandler.UpdateTask(ctx, id, h.userID, patch); err != nil {
		t.Fatal(err)
	}

	// A sync reader and an outbox consumer must see the same ordered edit.
	want := []eventstore.EventType{
		eventstore.EventTaskCreated, eventstore.EventTaskTitleUpdated,
		eventstore.EventTaskDescriptionUpdated, eventstore.EventTaskPriorityUpdated,
		eventstore.EventTaskDueDateUpdated, eventstore.EventTaskDueTimeUpdated,
		eventstore.EventTaskRecurrenceUpdated, eventstore.EventTaskReordered,
	}
	events, err := h.store.LoadByUserSince(ctx, h.userID, time.Time{}, 0)
	if err != nil {
		t.Fatal(err)
	}
	tx, err := h.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	rows, err := h.store.ClaimOutbox(ctx, tx, len(want)+1)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != len(want) || len(rows) != len(want) {
		t.Fatalf("got %d events and %d outbox rows, want %d each", len(events), len(rows), len(want))
	}
	if events[1].ID != firstID {
		t.Fatal("first update event did not retain the supplied ID")
	}
	for i, kind := range want {
		e, row := events[i], rows[i]
		if e.EventType != kind || e.Version != i+1 || e.AggregateID != id {
			t.Fatalf("event %d = %s v%d, want %s v%d on the edited task", i, e.EventType, e.Version, kind, i+1)
		}
		if row.EventID != e.ID || row.EventType != kind || row.Version != e.Version ||
			row.UserID != h.userID || row.AggregateID != id || row.AggregateType != e.AggregateType ||
			!row.Timestamp.Equal(e.Timestamp) || row.Counter != e.Counter || !bytes.Equal(row.Data, e.Data) {
			t.Errorf("outbox row %d differs from %s v%d", i, kind, e.Version)
		}
	}
}

func TestTaskPatchRejectsUnavailableListAtomically(t *testing.T) {
	h := setupHarness(t)
	ctx := t.Context()
	id, deleted, other := uuid.New(), uuid.New(), uuid.New()
	if err := h.cmdHandler.CreateTask(ctx, domain.CreateTask{TaskID: id, UserID: h.userID, Title: "Initial", Position: "a"}); err != nil {
		t.Fatal(err)
	}
	if err := h.cmdHandler.CreateList(ctx, domain.CreateList{ListID: deleted, UserID: h.userID, Name: "Removed"}); err != nil {
		t.Fatal(err)
	}
	if err := h.cmdHandler.DeleteList(ctx, deleted, h.userID, domain.DeleteList{DeletedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if err := h.cmdHandler.CreateList(ctx, domain.CreateList{ListID: other, UserID: uuid.New(), Name: "Other"}); err != nil {
		t.Fatal(err)
	}
	for _, listID := range []uuid.UUID{deleted, other, uuid.New()} {
		err := h.cmdHandler.UpdateTask(ctx, id, h.userID, domain.UpdateTask{
			Title: &domain.UpdateTaskTitle{Title: "Partial"},
			Move:  &domain.MoveTask{ListID: &listID, Position: "b"},
		})
		if !errors.Is(err, domain.ErrListNotFound) {
			t.Errorf("move error = %v, want list not found", err)
		}
	}
	events, err := h.store.LoadByAggregate(ctx, id)
	if err != nil || len(events) != 1 {
		t.Fatalf("got %d task events, want only the creation, err %v", len(events), err)
	}
	var queued int
	if err := h.pool.QueryRow(ctx, "SELECT count(*) FROM outbox WHERE aggregate_id=$1", id).Scan(&queued); err != nil || queued != 1 {
		t.Fatalf("got %d outbox entries, want only the creation, err %v", queued, err)
	}
}
