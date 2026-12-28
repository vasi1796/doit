package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rs/zerolog"

	"github.com/vasi1796/doit/internal/domain"
	"github.com/vasi1796/doit/internal/eventstore"
	"github.com/vasi1796/doit/internal/hlc"
)

// SyncCommander is the interface the sync handler needs from the domain command layer.
type SyncCommander interface {
	TaskCommander
	ListCommander
	LabelCommander
	UpdateList(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd domain.UpdateList) error
	UpdateLabel(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd domain.UpdateLabel) error
}

// SyncEventLoader is the interface the sync handler needs from the event store.
type SyncEventLoader interface {
	LoadUserPage(ctx context.Context, userID uuid.UUID, since time.Time, counter, limit int) ([]eventstore.Event, bool, error)
}

// SyncClock is the interface the sync handler needs from the HLC clock.
type SyncClock interface {
	Now() hlc.Timestamp
	Update(remote hlc.Timestamp) hlc.Timestamp
}

// Sync operation type constants.
const (
	OpCreateTask         = "CreateTask"
	OpUpdateTask         = "UpdateTask"
	OpCompleteTask       = "CompleteTask"
	OpUncompleteTask     = "UncompleteTask"
	OpDeleteTask         = "DeleteTask"
	OpRestoreTask        = "RestoreTask"
	OpAddLabel           = "AddLabel"
	OpRemoveLabel        = "RemoveLabel"
	OpCreateSubtask      = "CreateSubtask"
	OpCompleteSubtask    = "CompleteSubtask"
	OpUncompleteSubtask  = "UncompleteSubtask"
	OpUpdateSubtaskTitle = "UpdateSubtaskTitle"
	OpCreateList         = "CreateList"
	OpDeleteList         = "DeleteList"
	OpUpdateList         = "UpdateList"
	OpCreateLabel        = "CreateLabel"
	OpDeleteLabel        = "DeleteLabel"
	OpUpdateLabel        = "UpdateLabel"
)

// SyncHandler processes batched sync operations from clients.
type SyncHandler struct {
	cmds  SyncCommander
	store SyncEventLoader
	clock SyncClock

	pool   *pgxpool.Pool
	logger zerolog.Logger
}

func NewSyncHandler(cmds SyncCommander, store SyncEventLoader, clock SyncClock, pool *pgxpool.Pool, logger zerolog.Logger) *SyncHandler {
	return &SyncHandler{cmds: cmds, store: store, clock: clock, pool: pool, logger: logger}
}

type syncRequest struct {
	Limit      int             `json:"limit,omitempty"`
	Operations []syncOperation `json:"operations"`
	Cursor     *syncCursor     `json:"cursor"`
}

type syncOperation struct {
	OperationID *uuid.UUID      `json:"operation_id,omitempty"`
	Type        string          `json:"type"`
	AggregateID string          `json:"aggregate_id"`
	Data        json.RawMessage `json:"data"`
	HLCTime     int64           `json:"hlc_time"`
	HLCCounter  int             `json:"hlc_counter"`
}

type syncCursor struct {
	HLCTime    int64 `json:"hlc_time"`
	HLCCounter int   `json:"hlc_counter"`
}

type syncResponse struct {
	More      bool               `json:"more,omitempty"`
	Cursor    syncCursor         `json:"cursor"`
	Events    []eventstore.Event `json:"events"`
	FailedOps []int              `json:"failed_ops,omitempty"`
}

// Sync handles POST /api/v1/sync
func (h *SyncHandler) Sync(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, h.logger, r)
	if !ok {
		return
	}

	var req syncRequest
	if !readJSON(w, h.logger, r, &req) {
		return
	}

	// Process each operation through the CommandHandler.
	// Operations are processed sequentially to maintain ordering.
	var failedOps []int
	blocked := make(map[uuid.UUID]bool)
	for i, op := range req.Operations {
		// Update server HLC with client timestamp for causal ordering
		clientHLC := hlc.Timestamp{
			Time:    time.UnixMilli(op.HLCTime),
			Counter: op.HLCCounter,
		}
		h.clock.Update(clientHLC)

		aggID, err := uuid.Parse(op.AggregateID)
		if err != nil {
			h.logger.Warn().Int("operation_index", i).Msg("sync: invalid aggregate ID, skipping")
			failedOps = append(failedOps, i)
			continue
		}

		if op.OperationID != nil && blocked[aggID] {
			failedOps = append(failedOps, i)
			continue
		}
		if err := h.applyOperation(r.Context(), userID, aggID, op); err != nil {
			blocked[aggID] = true
			h.logger.Warn().Err(err).Int("operation_index", i).Str("aggregate_id", aggID.String()).Msg("sync: operation failed, skipping")
			failedOps = append(failedOps, i)
		}
	}

	resp := syncResponse{Events: []eventstore.Event{}, FailedOps: failedOps}
	if req.Cursor == nil {
		// Legacy push-only requests do not ask for an event history.
		now := h.clock.Now()
		resp.Cursor = syncCursor{HLCTime: now.Time.UnixMilli(), HLCCounter: now.Counter}
	} else {
		// Acknowledge successful pushes even if the pull fails, but never
		// advance past events the client did not receive.
		resp.Cursor = *req.Cursor
		since := time.UnixMilli(req.Cursor.HLCTime)
		events, more, err := h.store.LoadUserPage(r.Context(), userID, since, req.Cursor.HLCCounter, min(req.Limit, 1000))
		if err != nil {
			h.logger.Error().Err(err).Msg("sync: failed to load events for pull")
		} else if len(events) > 0 {
			resp.More = more
			resp.Events = events
			last := events[len(events)-1]
			stamp, counter := eventstore.SyncPosition(last.Timestamp, last.Counter)
			resp.Cursor = syncCursor{HLCTime: stamp.UnixMilli(), HLCCounter: counter}
		}
	}

	writeJSON(w, h.logger, http.StatusOK, resp)
}

// A lost response can cause a replay even after later edits or deletion.
// Only acknowledge a failed retry if its first event committed for this user.
func (h *SyncHandler) applyOperation(ctx context.Context, userID, aggID uuid.UUID, op syncOperation) error {
	if op.OperationID == nil {
		return h.dispatchOp(ctx, userID, aggID, op)
	}
	if *op.OperationID == uuid.Nil {
		return fmt.Errorf("sync: empty operation ID")
	}
	id := uuid.NewSHA1(userID, []byte(aggID.String()+":"+op.Type+":"+op.OperationID.String()))
	err := h.dispatchOp(domain.WithSyncEventID(ctx, id), userID, aggID, op)
	if err == nil {
		return nil
	}
	var committed bool
	if lookupErr := h.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM events WHERE id=$1 AND user_id=$2 AND aggregate_id=$3)`, id, userID, aggID).Scan(&committed); lookupErr != nil {
		return fmt.Errorf("checking sync retry: %w", lookupErr)
	}
	if committed {
		return nil
	}
	return err
}

func (h *SyncHandler) dispatchOp(ctx context.Context, userID, aggID uuid.UUID, op syncOperation) error {
	payload, err := decodeSyncData(op.Data)
	if err != nil {
		return err
	}
	data := payload.text

	switch op.Type {
	case OpCreateTask:
		cmd := domain.CreateTask{
			TaskID:      aggID,
			UserID:      userID,
			Title:       data["title"],
			Description: data["description"],
			Position:    data["position"],
		}
		if payload.priority != nil {
			cmd.Priority = *payload.priority
		}
		cmd.DueDate, err = parseTaskDueDate(payload.optionalText("due_date"))
		if err != nil {
			return err
		}
		if v := data["due_time"]; v != "" {
			cmd.DueTime = &v
		}
		cmd.ListID, err = payload.listID()
		if err != nil {
			return err
		}
		return h.cmds.CreateTask(ctx, cmd)

	case OpUpdateTask:
		patch, err := payload.taskUpdate()
		if err != nil {
			return err
		}
		return h.cmds.UpdateTask(ctx, aggID, userID, patch)

	case OpCompleteTask:
		return h.cmds.CompleteTask(ctx, aggID, userID, domain.CompleteTask{CompletedAt: time.Now().UTC()})

	case OpUncompleteTask:
		return h.cmds.UncompleteTask(ctx, aggID, userID, domain.UncompleteTask{})

	case OpDeleteTask:
		return h.cmds.DeleteTask(ctx, aggID, userID, domain.DeleteTask{DeletedAt: time.Now().UTC()})

	case OpRestoreTask:
		return h.cmds.RestoreTask(ctx, aggID, userID, domain.RestoreTask{})

	case OpAddLabel:
		labelID, err := payload.requiredID("label_id")
		if err != nil {
			return err
		}
		return h.cmds.AddLabel(ctx, aggID, userID, domain.AddLabel{LabelID: labelID})

	case OpRemoveLabel:
		labelID, err := payload.requiredID("label_id")
		if err != nil {
			return err
		}
		return h.cmds.RemoveLabel(ctx, aggID, userID, domain.RemoveLabel{LabelID: labelID})

	case OpCreateSubtask:
		subtaskID, err := payload.requiredID("subtask_id")
		if err != nil {
			return err
		}
		return h.cmds.CreateSubtask(ctx, aggID, userID, domain.CreateSubtask{
			SubtaskID: subtaskID,
			Title:     data["title"],
			Position:  data["position"],
		})

	case OpCompleteSubtask:
		subtaskID, err := payload.requiredID("subtask_id")
		if err != nil {
			return err
		}
		return h.cmds.CompleteSubtask(ctx, aggID, userID, domain.CompleteSubtask{
			SubtaskID:   subtaskID,
			CompletedAt: time.Now().UTC(),
		})

	case OpUncompleteSubtask:
		subtaskID, err := payload.requiredID("subtask_id")
		if err != nil {
			return err
		}
		return h.cmds.UncompleteSubtask(ctx, aggID, userID, domain.UncompleteSubtask{SubtaskID: subtaskID})

	case OpUpdateSubtaskTitle:
		subtaskID, err := payload.requiredID("subtask_id")
		if err != nil {
			return err
		}
		return h.cmds.UpdateSubtaskTitle(ctx, aggID, userID, domain.UpdateSubtaskTitle{
			SubtaskID: subtaskID,
			Title:     data["title"],
		})

	case OpCreateList:
		return h.cmds.CreateList(ctx, domain.CreateList{
			ListID:   aggID,
			UserID:   userID,
			Name:     data["name"],
			Colour:   data["colour"],
			Icon:     data["icon"],
			Position: data["position"],
		})

	case OpDeleteList:
		return h.cmds.DeleteList(ctx, aggID, userID, domain.DeleteList{DeletedAt: time.Now().UTC()})

	case OpUpdateList:
		return h.cmds.UpdateList(ctx, aggID, userID, domain.UpdateList{
			Name:     payload.optionalText("name"),
			Colour:   payload.optionalText("colour"),
			Position: payload.optionalText("position"),
		})

	case OpCreateLabel:
		return h.cmds.CreateLabel(ctx, domain.CreateLabel{
			LabelID:  aggID,
			UserID:   userID,
			Name:     data["name"],
			Colour:   data["colour"],
			Position: data["position"],
		})

	case OpDeleteLabel:
		return h.cmds.DeleteLabel(ctx, aggID, userID, domain.DeleteLabel{DeletedAt: time.Now().UTC()})

	case OpUpdateLabel:
		return h.cmds.UpdateLabel(ctx, aggID, userID, domain.UpdateLabel{
			Name:     payload.optionalText("name"),
			Colour:   payload.optionalText("colour"),
			Position: payload.optionalText("position"),
		})

	default:
		return fmt.Errorf("sync: unknown operation type")
	}
}

type syncData struct {
	text     map[string]string
	priority *domain.Priority
}

// Preserve empty strings for validation or explicit clears. Only omitted fields are nil.
func (d syncData) optionalText(key string) *string {
	value, ok := d.text[key]
	if !ok {
		return nil
	}
	return &value
}

func (d syncData) requiredID(key string) (uuid.UUID, error) {
	id, err := uuid.Parse(d.text[key])
	if err != nil {
		// The parser error can include part of the submitted value.
		return uuid.Nil, fmt.Errorf("sync: invalid %s", key)
	}
	return id, nil
}

func (d syncData) listID() (*uuid.UUID, error) {
	if d.text["list_id"] == "" {
		return nil, nil
	}
	id, err := d.requiredID("list_id")
	if err != nil {
		return nil, err
	}
	return &id, nil
}

func (d syncData) taskUpdate() (domain.UpdateTask, error) {
	listID, err := d.listID()
	if err != nil {
		return domain.UpdateTask{}, err
	}
	_, listProvided := d.text["list_id"]
	return taskUpdateCommand(UpdateTaskRequest{
		Title:          d.optionalText("title"),
		Description:    d.optionalText("description"),
		Priority:       (*int)(d.priority),
		DueDate:        d.optionalText("due_date"),
		DueTime:        d.optionalText("due_time"),
		RecurrenceRule: d.optionalText("recurrence_rule"),
		ListId:         listID,
		Position:       d.optionalText("position"),
	}, listProvided)
}

// Decode each operation separately so a bad field fails just that edit.
// Decode priority directly as an integer to avoid rounding via float64.
func decodeSyncData(raw json.RawMessage) (syncData, error) {
	var fields map[string]json.RawMessage
	if len(raw) != 0 {
		if err := json.Unmarshal(raw, &fields); err != nil {
			return syncData{}, fmt.Errorf("sync: invalid operation data: %w", err)
		}
	}
	data := syncData{text: make(map[string]string, len(fields))}
	for key, value := range fields {
		switch key {
		case "priority":
			if err := json.Unmarshal(value, &data.priority); err != nil || data.priority == nil || !data.priority.Valid() {
				return syncData{}, fmt.Errorf("sync: invalid priority")
			}
			continue
		case "due_date", "due_time", "list_id":
			// A null clears these fields just like the legacy empty string.
		case "title", "description", "recurrence_rule", "position", "name", "colour", "icon", "label_id", "subtask_id":
			if string(value) == "null" {
				return syncData{}, fmt.Errorf("sync: expected string for %s", key)
			}
		default:
			continue
		}
		var text string
		if err := json.Unmarshal(value, &text); err != nil {
			return syncData{}, fmt.Errorf("sync: invalid %s: %w", key, err)
		}
		data.text[key] = text
	}
	return data, nil
}
