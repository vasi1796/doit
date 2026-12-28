package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rs/zerolog"

	"github.com/vasi1796/doit/internal/domain"
	"github.com/vasi1796/doit/internal/eventstore"
	"github.com/vasi1796/doit/internal/hlc"

	"github.com/vasi1796/doit/internal/auth"
)

// --- Test mocks implementing SyncHandler interfaces ---

type mockSyncCommander struct {
	calls []string
	err   error
}

func (m *mockSyncCommander) CreateTask(_ context.Context, cmd domain.CreateTask) error {
	m.calls = append(m.calls, "CreateTask:"+cmd.Title)
	return m.err
}
func (m *mockSyncCommander) CompleteTask(_ context.Context, _ uuid.UUID, _ uuid.UUID, _ domain.CompleteTask) error {
	m.calls = append(m.calls, "CompleteTask")
	return m.err
}
func (m *mockSyncCommander) UncompleteTask(_ context.Context, _ uuid.UUID, _ uuid.UUID, _ domain.UncompleteTask) error {
	m.calls = append(m.calls, "UncompleteTask")
	return m.err
}
func (m *mockSyncCommander) DeleteTask(_ context.Context, _ uuid.UUID, _ uuid.UUID, _ domain.DeleteTask) error {
	m.calls = append(m.calls, "DeleteTask")
	return m.err
}
func (m *mockSyncCommander) RestoreTask(_ context.Context, _ uuid.UUID, _ uuid.UUID, _ domain.RestoreTask) error {
	m.calls = append(m.calls, "RestoreTask")
	return m.err
}
func (m *mockSyncCommander) AddLabel(_ context.Context, _ uuid.UUID, _ uuid.UUID, _ domain.AddLabel) error {
	m.calls = append(m.calls, "AddLabel")
	return m.err
}
func (m *mockSyncCommander) RemoveLabel(_ context.Context, _ uuid.UUID, _ uuid.UUID, _ domain.RemoveLabel) error {
	m.calls = append(m.calls, "RemoveLabel")
	return m.err
}
func (m *mockSyncCommander) CreateSubtask(_ context.Context, _ uuid.UUID, _ uuid.UUID, _ domain.CreateSubtask) error {
	m.calls = append(m.calls, "CreateSubtask")
	return m.err
}
func (m *mockSyncCommander) CompleteSubtask(_ context.Context, _ uuid.UUID, _ uuid.UUID, _ domain.CompleteSubtask) error {
	m.calls = append(m.calls, "CompleteSubtask")
	return m.err
}
func (m *mockSyncCommander) UncompleteSubtask(_ context.Context, _ uuid.UUID, _ uuid.UUID, _ domain.UncompleteSubtask) error {
	m.calls = append(m.calls, "UncompleteSubtask")
	return m.err
}
func (m *mockSyncCommander) UpdateSubtaskTitle(_ context.Context, _ uuid.UUID, _ uuid.UUID, _ domain.UpdateSubtaskTitle) error {
	m.calls = append(m.calls, "UpdateSubtaskTitle")
	return m.err
}
func (m *mockSyncCommander) CreateList(_ context.Context, cmd domain.CreateList) error {
	m.calls = append(m.calls, "CreateList:"+cmd.Name)
	return m.err
}
func (m *mockSyncCommander) DeleteList(_ context.Context, _ uuid.UUID, _ uuid.UUID, _ domain.DeleteList) error {
	m.calls = append(m.calls, "DeleteList")
	return m.err
}
func describeEntityUpdate(op string, name, colour, position *string) string {
	s := op
	if name != nil {
		s += ":name=" + *name
	}
	if colour != nil {
		s += ":colour=" + *colour
	}
	if position != nil {
		s += ":position=" + *position
	}
	return s
}
func (m *mockSyncCommander) UpdateList(_ context.Context, _ uuid.UUID, _ uuid.UUID, cmd domain.UpdateList) error {
	m.calls = append(m.calls, describeEntityUpdate("UpdateList", cmd.Name, cmd.Colour, cmd.Position))
	return m.err
}
func (m *mockSyncCommander) UpdateLabel(_ context.Context, _ uuid.UUID, _ uuid.UUID, cmd domain.UpdateLabel) error {
	m.calls = append(m.calls, describeEntityUpdate("UpdateLabel", cmd.Name, cmd.Colour, cmd.Position))
	return m.err
}
func (m *mockSyncCommander) CreateLabel(_ context.Context, cmd domain.CreateLabel) error {
	m.calls = append(m.calls, "CreateLabel:"+cmd.Name)
	return m.err
}
func (m *mockSyncCommander) DeleteLabel(_ context.Context, _ uuid.UUID, _ uuid.UUID, _ domain.DeleteLabel) error {
	m.calls = append(m.calls, "DeleteLabel")
	return m.err
}

type mockSyncEventLoader struct {
	events []eventstore.Event
	err    error
}

func (m *mockSyncEventLoader) LoadUserPage(_ context.Context, _ uuid.UUID, _ time.Time, _, _ int) ([]eventstore.Event, bool, error) {
	return m.events, false, m.err
}

type mockSyncClock struct{}

func (m *mockSyncClock) Now() hlc.Timestamp {
	return hlc.Timestamp{Time: time.Now().UTC(), Counter: 0}
}
func (m *mockSyncClock) Update(_ hlc.Timestamp) hlc.Timestamp {
	return hlc.Timestamp{Time: time.Now().UTC(), Counter: 0}
}

func newTestSyncHandler(cmds SyncCommander) *SyncHandler {
	logger := zerolog.Nop()
	return NewSyncHandler(
		cmds,
		&mockSyncEventLoader{},
		&mockSyncClock{},

		nil, // pool not needed for sync tests
		logger,
	)
}

func syncJSON(t *testing.T, data any) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func doSyncRequest(t *testing.T, handler *SyncHandler, userID uuid.UUID, body syncRequest) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/sync", bytes.NewReader(syncJSON(t, body)))
	req.Header.Set("Content-Type", "application/json")
	ctx := auth.WithUserID(req.Context(), userID)
	req = req.WithContext(ctx)
	w := httptest.NewRecorder()
	handler.Sync(w, req)
	return w
}

func TestSyncCreateTask(t *testing.T) {
	cmds := &mockSyncCommander{}
	h := newTestSyncHandler(cmds)
	userID := uuid.New()
	taskID := uuid.New()

	w := doSyncRequest(t, h, userID, syncRequest{
		Operations: []syncOperation{
			{
				Type:        "CreateTask",
				AggregateID: taskID.String(),
				Data:        syncJSON(t, map[string]any{"title": "Test task", "priority": 1, "position": "a"}),
				HLCTime:     time.Now().UnixMilli(),
				HLCCounter:  0,
			},
		},
	})

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if len(cmds.calls) != 1 || cmds.calls[0] != "CreateTask:Test task" {
		t.Errorf("calls = %v, want [CreateTask:Test task]", cmds.calls)
	}
}

func TestSyncMultipleOperations(t *testing.T) {
	cmds := &mockSyncCommander{}
	h := newTestSyncHandler(cmds)
	userID := uuid.New()

	w := doSyncRequest(t, h, userID, syncRequest{
		Operations: []syncOperation{
			{Type: "CreateTask", AggregateID: uuid.New().String(), Data: syncJSON(t, map[string]any{"title": "Task 1", "priority": 0, "position": "a"}), HLCTime: time.Now().UnixMilli()},
			{Type: "CompleteTask", AggregateID: uuid.New().String(), Data: syncJSON(t, map[string]any{}), HLCTime: time.Now().UnixMilli()},
			{Type: "CreateList", AggregateID: uuid.New().String(), Data: syncJSON(t, map[string]any{"name": "Work", "colour": "#ff0000", "position": "a"}), HLCTime: time.Now().UnixMilli()},
		},
	})

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if len(cmds.calls) != 3 {
		t.Fatalf("calls = %d, want 3", len(cmds.calls))
	}
}

func TestSyncInvalidAggregateID(t *testing.T) {
	cmds := &mockSyncCommander{}
	h := newTestSyncHandler(cmds)
	userID := uuid.New()

	w := doSyncRequest(t, h, userID, syncRequest{
		Operations: []syncOperation{
			{Type: "CreateTask", AggregateID: "not-a-uuid", Data: syncJSON(t, map[string]any{"title": "Bad", "priority": 0, "position": "a"}), HLCTime: time.Now().UnixMilli()},
		},
	})

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (continue on failure)", w.Code)
	}

	var resp syncResponse
	json.NewDecoder(w.Body).Decode(&resp)
	if len(resp.FailedOps) != 1 || resp.FailedOps[0] != 0 {
		t.Errorf("FailedOps = %v, want [0]", resp.FailedOps)
	}
	if len(cmds.calls) != 0 {
		t.Errorf("calls = %v, want none (operation should be skipped)", cmds.calls)
	}
}

func TestSyncWarningsOmitInvalidInput(t *testing.T) {
	var logs bytes.Buffer
	h := newTestSyncHandler(&mockSyncCommander{})
	h.logger = zerolog.New(&logs)
	const invalid = "untrusted"
	w := doSyncRequest(t, h, uuid.New(), syncRequest{Operations: []syncOperation{
		{Type: OpCompleteTask, AggregateID: invalid},
		{Type: invalid, AggregateID: uuid.NewString()},
		{Type: OpUpdateTask, AggregateID: uuid.NewString(), Data: syncJSON(t, map[string]string{"due_date": invalid})},
		{Type: OpAddLabel, AggregateID: uuid.NewString(), Data: syncJSON(t, map[string]string{"label_id": invalid + uuid.NewString()})},
	}})
	var resp syncResponse
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &resp) != nil || !slices.Equal(resp.FailedOps, []int{0, 1, 2, 3}) {
		t.Fatalf("unexpected sync response: %d %s", w.Code, w.Body.String())
	}
	if bytes.Contains(logs.Bytes(), []byte(invalid)) {
		t.Error("sync warnings included unvalidated request values")
	}
	decoder := json.NewDecoder(&logs)
	for _, i := range resp.FailedOps {
		var warning struct {
			Index *int `json:"operation_index"`
		}
		if err := decoder.Decode(&warning); err != nil || warning.Index == nil || *warning.Index != i {
			t.Fatalf("missing warning for operation %d", i)
		}
	}
}

func TestSyncUnknownOperationType(t *testing.T) {
	cmds := &mockSyncCommander{}
	h := newTestSyncHandler(cmds)
	userID := uuid.New()

	w := doSyncRequest(t, h, userID, syncRequest{
		Operations: []syncOperation{
			{Type: "UnknownOp", AggregateID: uuid.New().String(), Data: syncJSON(t, map[string]any{}), HLCTime: time.Now().UnixMilli()},
		},
	})

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if len(cmds.calls) != 0 {
		t.Errorf("calls = %v, want none", cmds.calls)
	}
}

func TestSyncUpdateTaskDispatchesFieldCommands(t *testing.T) {
	cmds := &mockSyncCommander{}
	h := newTestSyncHandler(cmds)
	userID := uuid.New()
	taskID := uuid.New()

	w := doSyncRequest(t, h, userID, syncRequest{
		Operations: []syncOperation{
			{
				Type:        "UpdateTask",
				AggregateID: taskID.String(),
				Data:        syncJSON(t, map[string]any{"title": "New title", "priority": float64(2)}),
				HLCTime:     time.Now().UnixMilli(),
			},
		},
	})

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if len(cmds.calls) != 2 {
		t.Fatalf("calls = %v, want 2 (title + priority)", cmds.calls)
	}
}

func TestSyncResponseIncludesCursor(t *testing.T) {
	cmds := &mockSyncCommander{}
	h := newTestSyncHandler(cmds)
	userID := uuid.New()

	w := doSyncRequest(t, h, userID, syncRequest{
		Operations: []syncOperation{},
	})

	var resp syncResponse
	json.NewDecoder(w.Body).Decode(&resp)

	if resp.Cursor.HLCTime == 0 {
		t.Error("cursor HLC time should be non-zero")
	}
}

func TestSyncUpdateTaskPositionOnlyDispatchesReorder(t *testing.T) {
	cmds := &mockSyncCommander{}
	h := newTestSyncHandler(cmds)
	userID := uuid.New()
	taskID := uuid.New()

	w := doSyncRequest(t, h, userID, syncRequest{
		Operations: []syncOperation{
			{
				Type:        "UpdateTask",
				AggregateID: taskID.String(),
				Data:        syncJSON(t, map[string]any{"position": "b"}),
				HLCTime:     time.Now().UnixMilli(),
			},
		},
	})

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if len(cmds.calls) != 1 || cmds.calls[0] != "ReorderTask" {
		t.Errorf("calls = %v, want [ReorderTask]", cmds.calls)
	}
}

func TestSyncDispatchOpAllTypes(t *testing.T) {
	labelID := uuid.New()
	subtaskID := uuid.New()

	tests := []struct {
		name       string
		opType     string
		data       map[string]any
		wantCalls  []string
		wantFailed bool
	}{
		{
			name:      "DeleteTask dispatches DeleteTask",
			opType:    "DeleteTask",
			data:      map[string]any{},
			wantCalls: []string{"DeleteTask"},
		},
		{
			name:      "RestoreTask dispatches RestoreTask",
			opType:    "RestoreTask",
			data:      map[string]any{},
			wantCalls: []string{"RestoreTask"},
		},
		{
			name:      "UncompleteTask dispatches UncompleteTask",
			opType:    "UncompleteTask",
			data:      map[string]any{},
			wantCalls: []string{"UncompleteTask"},
		},
		{
			name:      "AddLabel dispatches AddLabel with label_id",
			opType:    "AddLabel",
			data:      map[string]any{"label_id": labelID.String()},
			wantCalls: []string{"AddLabel"},
		},
		{
			name:       "AddLabel fails with invalid label_id",
			opType:     "AddLabel",
			data:       map[string]any{"label_id": "not-a-uuid"},
			wantCalls:  []string{},
			wantFailed: true,
		},
		{
			name:      "UpdateTask with valid due_date dispatches UpdateTaskDueDate",
			opType:    "UpdateTask",
			data:      map[string]any{"due_date": "2026-08-10"},
			wantCalls: []string{"UpdateTaskDueDate"},
		},
		{
			name:      "UpdateTask with null due_date clears via UpdateTaskDueDate",
			opType:    "UpdateTask",
			data:      map[string]any{"due_date": nil},
			wantCalls: []string{"UpdateTaskDueDate"},
		},
		{
			name:       "UpdateTask with malformed due_date fails instead of clearing",
			opType:     "UpdateTask",
			data:       map[string]any{"due_date": "10/08/2026"},
			wantCalls:  []string{},
			wantFailed: true,
		},
		{
			name:       "UpdateTask with malformed due_date dispatches no other field either",
			opType:     "UpdateTask",
			data:       map[string]any{"title": "New title", "due_date": "10/08/2026"},
			wantCalls:  []string{},
			wantFailed: true,
		},
		{
			name:       "UpdateTask with malformed list_id dispatches nothing",
			opType:     "UpdateTask",
			data:       map[string]any{"title": "New title", "list_id": "not-a-uuid"},
			wantCalls:  []string{},
			wantFailed: true,
		},
		{
			name:       "CreateTask with malformed due_date fails the op",
			opType:     "CreateTask",
			data:       map[string]any{"title": "x", "position": "a", "due_date": "not-a-date"},
			wantCalls:  []string{},
			wantFailed: true,
		},
		{
			name:       "CreateTask with malformed list_id fails the op",
			opType:     "CreateTask",
			data:       map[string]any{"title": "x", "position": "a", "list_id": "not-a-uuid"},
			wantCalls:  []string{},
			wantFailed: true,
		},
		{
			name:      "RemoveLabel dispatches RemoveLabel with label_id",
			opType:    "RemoveLabel",
			data:      map[string]any{"label_id": labelID.String()},
			wantCalls: []string{"RemoveLabel"},
		},
		{
			name:       "RemoveLabel fails with invalid label_id",
			opType:     "RemoveLabel",
			data:       map[string]any{"label_id": "bad"},
			wantCalls:  []string{},
			wantFailed: true,
		},
		{
			name:      "CreateSubtask dispatches with subtask_id, title, position",
			opType:    "CreateSubtask",
			data:      map[string]any{"subtask_id": subtaskID.String(), "title": "Sub 1", "position": "a"},
			wantCalls: []string{"CreateSubtask"},
		},
		{
			name:       "CreateSubtask fails with invalid subtask_id",
			opType:     "CreateSubtask",
			data:       map[string]any{"subtask_id": "bad", "title": "Sub 1", "position": "a"},
			wantCalls:  []string{},
			wantFailed: true,
		},
		{
			name:      "CompleteSubtask dispatches with subtask_id",
			opType:    "CompleteSubtask",
			data:      map[string]any{"subtask_id": subtaskID.String()},
			wantCalls: []string{"CompleteSubtask"},
		},
		{
			name:       "CompleteSubtask fails with invalid subtask_id",
			opType:     "CompleteSubtask",
			data:       map[string]any{"subtask_id": "bad"},
			wantCalls:  []string{},
			wantFailed: true,
		},
		{
			name:      "UncompleteSubtask dispatches with subtask_id",
			opType:    "UncompleteSubtask",
			data:      map[string]any{"subtask_id": subtaskID.String()},
			wantCalls: []string{"UncompleteSubtask"},
		},
		{
			name:       "UncompleteSubtask fails with invalid subtask_id",
			opType:     "UncompleteSubtask",
			data:       map[string]any{"subtask_id": "bad"},
			wantCalls:  []string{},
			wantFailed: true,
		},
		{
			name:      "UpdateSubtaskTitle dispatches with subtask_id and title",
			opType:    "UpdateSubtaskTitle",
			data:      map[string]any{"subtask_id": subtaskID.String(), "title": "Updated sub"},
			wantCalls: []string{"UpdateSubtaskTitle"},
		},
		{
			name:       "UpdateSubtaskTitle fails with invalid subtask_id",
			opType:     "UpdateSubtaskTitle",
			data:       map[string]any{"subtask_id": "bad", "title": "Updated sub"},
			wantCalls:  []string{},
			wantFailed: true,
		},
		{
			name:      "CreateList dispatches with name, colour, position",
			opType:    "CreateList",
			data:      map[string]any{"name": "Work", "colour": "#ff0000", "position": "a"},
			wantCalls: []string{"CreateList:Work"},
		},
		{
			name:      "DeleteList dispatches DeleteList",
			opType:    "DeleteList",
			data:      map[string]any{},
			wantCalls: []string{"DeleteList"},
		},
		{
			name:      "UpdateList with name and colour dispatches one atomic command",
			opType:    "UpdateList",
			data:      map[string]any{"name": "Renamed", "colour": "#00ff00"},
			wantCalls: []string{"UpdateList:name=Renamed:colour=#00ff00"},
		},
		{
			name:      "UpdateList with name only omits colour from the command",
			opType:    "UpdateList",
			data:      map[string]any{"name": "Renamed"},
			wantCalls: []string{"UpdateList:name=Renamed"},
		},
		{
			name:      "UpdateList passes empty name through for domain validation",
			opType:    "UpdateList",
			data:      map[string]any{"name": "", "colour": "#00ff00"},
			wantCalls: []string{"UpdateList:name=:colour=#00ff00"},
		},
		{
			name:      "UpdateList with position only dispatches a reorder-carrying command",
			opType:    "UpdateList",
			data:      map[string]any{"position": "aO"},
			wantCalls: []string{"UpdateList:position=aO"},
		},
		{
			name:      "CreateLabel dispatches with name, colour",
			opType:    "CreateLabel",
			data:      map[string]any{"name": "Urgent", "colour": "#ff0000", "position": "a"},
			wantCalls: []string{"CreateLabel:Urgent"},
		},
		{
			name:      "UpdateLabel with name and colour dispatches one atomic command",
			opType:    "UpdateLabel",
			data:      map[string]any{"name": "Important", "colour": "#0000ff"},
			wantCalls: []string{"UpdateLabel:name=Important:colour=#0000ff"},
		},
		{
			name:      "UpdateLabel with colour only omits name from the command",
			opType:    "UpdateLabel",
			data:      map[string]any{"colour": "#0000ff"},
			wantCalls: []string{"UpdateLabel:colour=#0000ff"},
		},
		{
			name:      "UpdateLabel with name and position stays one atomic command",
			opType:    "UpdateLabel",
			data:      map[string]any{"name": "Important", "position": "aO"},
			wantCalls: []string{"UpdateLabel:name=Important:position=aO"},
		},
		{
			name:      "DeleteLabel dispatches DeleteLabel",
			opType:    "DeleteLabel",
			data:      map[string]any{},
			wantCalls: []string{"DeleteLabel"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			cmds := &mockSyncCommander{}
			h := newTestSyncHandler(cmds)
			userID := uuid.New()
			aggID := uuid.New()

			w := doSyncRequest(t, h, userID, syncRequest{
				Operations: []syncOperation{
					{
						Type:        tc.opType,
						AggregateID: aggID.String(),
						Data:        syncJSON(t, tc.data),
						HLCTime:     time.Now().UnixMilli(),
					},
				},
			})

			if w.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200", w.Code)
			}

			var resp syncResponse
			json.NewDecoder(w.Body).Decode(&resp)

			if tc.wantFailed {
				if len(resp.FailedOps) == 0 {
					t.Errorf("expected operation to fail, but FailedOps is empty")
				}
				if len(cmds.calls) != 0 {
					t.Errorf("calls = %v, want none for failed operation", cmds.calls)
				}
				return
			}

			if len(resp.FailedOps) != 0 {
				t.Errorf("FailedOps = %v, want none", resp.FailedOps)
			}

			if len(cmds.calls) != len(tc.wantCalls) {
				t.Fatalf("calls = %v, want %v", cmds.calls, tc.wantCalls)
			}
			for i, want := range tc.wantCalls {
				if cmds.calls[i] != want {
					t.Errorf("calls[%d] = %q, want %q", i, cmds.calls[i], want)
				}
			}
		})
	}
}

func TestSyncUpdateTaskFieldCombinations(t *testing.T) {
	listID := uuid.New()

	tests := []struct {
		name      string
		data      map[string]any
		wantCalls []string
	}{
		{
			name:      "explicit clears and zero priority are edits",
			data:      map[string]any{"description": "", "priority": 0, "recurrence_rule": ""},
			wantCalls: []string{"UpdateTaskDescription", "UpdateTaskPriority", "UpdateTaskRecurrence"},
		},
		{
			name:      "unrecognised fields do not block a known edit",
			data:      map[string]any{"title": "Edited", "extra": []int{1}},
			wantCalls: []string{"UpdateTaskTitle:Edited"},
		},
		{
			name:      "description only",
			data:      map[string]any{"description": "A detailed description"},
			wantCalls: []string{"UpdateTaskDescription"},
		},
		{
			name:      "due_date only with valid date",
			data:      map[string]any{"due_date": "2026-04-15"},
			wantCalls: []string{"UpdateTaskDueDate"},
		},
		{
			name:      "due_time only",
			data:      map[string]any{"due_time": "14:30"},
			wantCalls: []string{"UpdateTaskDueTime"},
		},
		{
			name:      "recurrence_rule only",
			data:      map[string]any{"recurrence_rule": "FREQ=DAILY;INTERVAL=1"},
			wantCalls: []string{"UpdateTaskRecurrence"},
		},
		{
			name:      "list_id + position dispatches MoveTask",
			data:      map[string]any{"list_id": listID.String(), "position": "c"},
			wantCalls: []string{"MoveTask"},
		},
		{
			name:      "legacy empty strings clear date, time and list",
			data:      map[string]any{"due_date": "", "due_time": "", "list_id": ""},
			wantCalls: []string{"UpdateTaskDueDate", "UpdateTaskDueTime", "MoveTask"},
		},
		{
			name:      "null list moves task to Inbox",
			data:      map[string]any{"list_id": nil},
			wantCalls: []string{"MoveTask"},
		},
		{
			name:      "clearing due_date with null value",
			data:      map[string]any{"due_date": nil},
			wantCalls: []string{"UpdateTaskDueDate"},
		},
		{
			name:      "clearing due_time with null value",
			data:      map[string]any{"due_time": nil},
			wantCalls: []string{"UpdateTaskDueTime"},
		},
		{
			name:      "description + due_date + priority together",
			data:      map[string]any{"description": "desc", "due_date": "2026-05-01", "priority": float64(3)},
			wantCalls: []string{"UpdateTaskDescription", "UpdateTaskPriority", "UpdateTaskDueDate"},
		},
		{
			name:      "title + recurrence_rule + due_time",
			data:      map[string]any{"title": "Updated", "recurrence_rule": "FREQ=WEEKLY", "due_time": "09:00"},
			wantCalls: []string{"UpdateTaskTitle:Updated", "UpdateTaskDueTime", "UpdateTaskRecurrence"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			cmds := &mockSyncCommander{}
			h := newTestSyncHandler(cmds)
			userID := uuid.New()
			taskID := uuid.New()

			w := doSyncRequest(t, h, userID, syncRequest{
				Operations: []syncOperation{
					{
						Type:        "UpdateTask",
						AggregateID: taskID.String(),
						Data:        syncJSON(t, tc.data),
						HLCTime:     time.Now().UnixMilli(),
					},
				},
			})

			if w.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200", w.Code)
			}

			var resp syncResponse
			json.NewDecoder(w.Body).Decode(&resp)

			if len(resp.FailedOps) != 0 {
				t.Errorf("FailedOps = %v, want none", resp.FailedOps)
			}

			if len(cmds.calls) != len(tc.wantCalls) {
				t.Fatalf("calls = %v, want %v", cmds.calls, tc.wantCalls)
			}

			// Check that all expected calls are present (order may vary for some fields)
			callSet := make(map[string]bool)
			for _, c := range cmds.calls {
				callSet[c] = true
			}
			for _, want := range tc.wantCalls {
				if !callSet[want] {
					t.Errorf("expected call %q not found in %v", want, cmds.calls)
				}
			}
		})
	}
}

func TestSyncExplicitClearsPreserveOmittedFields(t *testing.T) {
	want := domain.UpdateTask{
		DueDate: &domain.UpdateTaskDueDate{},
		DueTime: &domain.UpdateTaskDueTime{},
		Move:    &domain.MoveTask{Position: "b"},
	}
	for _, clear := range []any{nil, ""} {
		cmds := &taskUpdateRecorder{}
		data := map[string]any{"due_date": clear, "due_time": clear, "list_id": clear, "position": "b"}
		rr := doSyncRequest(t, newTestSyncHandler(cmds), uuid.New(), syncRequest{Operations: []syncOperation{
			{Type: OpUpdateTask, AggregateID: uuid.NewString(), Data: syncJSON(t, data)},
		}})
		if rr.Code != http.StatusOK || len(cmds.updates) != 1 {
			t.Fatalf("clear with %#v: status %d, commands %d", clear, rr.Code, len(cmds.updates))
		}
		if got := cmds.updates[0]; !reflect.DeepEqual(got, want) {
			t.Errorf("clear with %#v: got %+v, want %+v", clear, got, want)
		}
	}
}

func TestSyncRejectsMalformedFieldsWithoutApplyingPartialEdits(t *testing.T) {
	tests := []struct {
		name string
		op   string
		data any
	}{
		{"non-object data", OpUpdateTask, []int{1}},
		{"create with a string priority", OpCreateTask, map[string]any{"title": "New", "position": "a", "priority": "2"}},
		{"create with a fractional priority", OpCreateTask, map[string]any{"title": "New", "priority": 1.5}},
		{"invalid title", OpUpdateTask, map[string]any{"title": 123, "priority": 2}},
		{"string priority", OpUpdateTask, map[string]any{"title": "Partial", "priority": "high"}},
		{"fractional priority", OpUpdateTask, map[string]any{"title": "Partial", "priority": 1.5}},
		{"rounded fraction", OpUpdateTask, map[string]any{"priority": json.Number("1.000000000000000001")}},
		{"oversized priority", OpUpdateTask, map[string]any{"priority": json.Number("1e400")}},
		{"negative priority", OpUpdateTask, map[string]any{"priority": -1}},
		{"out of range priority", OpUpdateTask, map[string]any{"priority": 4}},
		{"null priority", OpUpdateTask, map[string]any{"title": "Partial", "priority": nil}},
		{"object description", OpUpdateTask, map[string]any{"title": "Partial", "description": map[string]any{}}},
		{"null description", OpUpdateTask, map[string]any{"description": nil}},
		{"boolean recurrence", OpUpdateTask, map[string]any{"recurrence_rule": false}},
		{"array due time", OpUpdateTask, map[string]any{"due_time": []int{12, 30}}},
		{"invalid move position", OpUpdateTask, map[string]any{"list_id": nil, "position": 1}},
		{"invalid subtask title", OpUpdateSubtaskTitle, map[string]any{"subtask_id": uuid.New(), "title": false}},
		{"invalid list icon", OpCreateList, map[string]any{"name": "Work", "icon": 7}},
		{"invalid list colour", OpUpdateList, map[string]any{"name": "Work", "colour": true}},
		{"invalid label position", OpUpdateLabel, map[string]any{"name": "Work", "position": []string{}}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			cmds := &mockSyncCommander{}
			w := doSyncRequest(t, newTestSyncHandler(cmds), uuid.New(), syncRequest{
				Operations: []syncOperation{
					{Type: tt.op, AggregateID: uuid.New().String(), Data: syncJSON(t, tt.data)},
					{Type: OpCompleteTask, AggregateID: uuid.New().String()},
				},
			})
			var resp syncResponse
			if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &resp) != nil || !slices.Equal(resp.FailedOps, []int{0}) {
				t.Errorf("unexpected sync response %d %s", w.Code, w.Body.String())
			}
			if !slices.Equal(cmds.calls, []string{"CompleteTask"}) {
				t.Errorf("commands = %v, want only the unrelated completion", cmds.calls)
			}
		})
	}
}

func TestSyncPullCursor(t *testing.T) {
	previous := syncCursor{HLCTime: 1000, HLCCounter: 2}
	for _, tc := range []struct {
		name   string
		loader mockSyncEventLoader
		want   syncCursor
	}{
		{"idle", mockSyncEventLoader{}, previous},
		{"failed read", mockSyncEventLoader{err: context.Canceled}, previous},
		{"same millisecond", mockSyncEventLoader{events: []eventstore.Event{
			{Timestamp: time.UnixMilli(1000), Counter: 3},
			{Timestamp: time.UnixMilli(1000), Counter: 4},
		}}, syncCursor{HLCTime: 1000, HLCCounter: 4}},
		{"legacy microseconds", mockSyncEventLoader{events: []eventstore.Event{
			{Timestamp: time.UnixMicro(1000123)},
		}}, syncCursor{HLCTime: 1001, HLCCounter: -1}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newTestSyncHandler(&mockSyncCommander{})
			h.store = &tc.loader
			w := doSyncRequest(t, h, uuid.New(), syncRequest{Cursor: &previous})
			var resp syncResponse
			if err := json.NewDecoder(w.Body).Decode(&resp); err != nil {
				t.Fatal(err)
			}
			if resp.Cursor != tc.want || len(resp.Events) != len(tc.loader.events) {
				t.Fatalf("got cursor %+v and %d events, want %+v and %d events", resp.Cursor, len(resp.Events), tc.want, len(tc.loader.events))
			}
		})
	}
}

func (m *mockSyncCommander) UpdateTask(_ context.Context, _, _ uuid.UUID, cmd domain.UpdateTask) error {
	if cmd.Title != nil {
		m.calls = append(m.calls, "UpdateTaskTitle:"+cmd.Title.Title)
	}
	if cmd.Description != nil {
		m.calls = append(m.calls, "UpdateTaskDescription")
	}
	if cmd.Priority != nil {
		m.calls = append(m.calls, "UpdateTaskPriority")
	}
	if cmd.DueDate != nil {
		m.calls = append(m.calls, "UpdateTaskDueDate")
	}
	if cmd.DueTime != nil {
		m.calls = append(m.calls, "UpdateTaskDueTime")
	}
	if cmd.Recurrence != nil {
		m.calls = append(m.calls, "UpdateTaskRecurrence")
	}
	if cmd.Move != nil {
		m.calls = append(m.calls, "MoveTask")
	}
	if cmd.Reorder != nil {
		m.calls = append(m.calls, "ReorderTask")
	}
	return m.err
}
