package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/rs/zerolog"

	"github.com/vasi1796/doit/internal/auth"
	"github.com/vasi1796/doit/internal/domain"
)

type mockTaskCommander struct {
	err     error
	lastCmd any
}

func (m *mockTaskCommander) CreateTask(_ context.Context, cmd domain.CreateTask) error {
	m.lastCmd = cmd
	return m.err
}
func (m *mockTaskCommander) CompleteTask(_ context.Context, _ uuid.UUID, _ uuid.UUID, cmd domain.CompleteTask) error {
	m.lastCmd = cmd
	return m.err
}
func (m *mockTaskCommander) UncompleteTask(_ context.Context, _ uuid.UUID, _ uuid.UUID, cmd domain.UncompleteTask) error {
	m.lastCmd = cmd
	return m.err
}
func (m *mockTaskCommander) DeleteTask(_ context.Context, _ uuid.UUID, _ uuid.UUID, cmd domain.DeleteTask) error {
	m.lastCmd = cmd
	return m.err
}
func (m *mockTaskCommander) AddLabel(_ context.Context, _ uuid.UUID, _ uuid.UUID, cmd domain.AddLabel) error {
	m.lastCmd = cmd
	return m.err
}
func (m *mockTaskCommander) RemoveLabel(_ context.Context, _ uuid.UUID, _ uuid.UUID, cmd domain.RemoveLabel) error {
	m.lastCmd = cmd
	return m.err
}
func (m *mockTaskCommander) CreateSubtask(_ context.Context, _ uuid.UUID, _ uuid.UUID, cmd domain.CreateSubtask) error {
	m.lastCmd = cmd
	return m.err
}
func (m *mockTaskCommander) CompleteSubtask(_ context.Context, _ uuid.UUID, _ uuid.UUID, cmd domain.CompleteSubtask) error {
	m.lastCmd = cmd
	return m.err
}
func (m *mockTaskCommander) RestoreTask(_ context.Context, _ uuid.UUID, _ uuid.UUID, cmd domain.RestoreTask) error {
	m.lastCmd = cmd
	return m.err
}
func (m *mockTaskCommander) UncompleteSubtask(_ context.Context, _ uuid.UUID, _ uuid.UUID, cmd domain.UncompleteSubtask) error {
	m.lastCmd = cmd
	return m.err
}
func (m *mockTaskCommander) UpdateSubtaskTitle(_ context.Context, _ uuid.UUID, _ uuid.UUID, cmd domain.UpdateSubtaskTitle) error {
	m.lastCmd = cmd
	return m.err
}

func withUserContext(r *http.Request, userID uuid.UUID) *http.Request {
	ctx := auth.WithUserID(r.Context(), userID)
	return r.WithContext(ctx)
}

func withChiParam(r *http.Request, key, value string) *http.Request {
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add(key, value)
	return r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rctx))
}

func TestTaskHandlerCreate(t *testing.T) {
	userID := uuid.New()
	listID := uuid.New()

	tests := []struct {
		name       string
		body       string
		cmdErr     error
		hasUser    bool
		wantStatus int
	}{
		{
			name:       "success",
			body:       `{"title":"Buy milk","priority":1,"list_id":"` + listID.String() + `","position":"a"}`,
			hasUser:    true,
			wantStatus: http.StatusCreated,
		},
		{
			name:       "validation error",
			body:       `{"title":"","priority":1,"list_id":"` + listID.String() + `","position":"a"}`,
			cmdErr:     domain.ErrEmptyTitle,
			hasUser:    true,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "invalid JSON",
			body:       `{bad`,
			hasUser:    true,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "no auth",
			body:       `{"title":"Buy milk"}`,
			hasUser:    false,
			wantStatus: http.StatusUnauthorized,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			mock := &mockTaskCommander{err: tc.cmdErr}
			h := NewTaskHandler(mock, nil, zerolog.Nop())

			req := httptest.NewRequest(http.MethodPost, "/api/v1/tasks", strings.NewReader(tc.body))
			if tc.hasUser {
				req = withUserContext(req, userID)
			}

			rr := httptest.NewRecorder()
			h.Create(rr, req)

			if rr.Code != tc.wantStatus {
				t.Errorf("status = %d, want %d", rr.Code, tc.wantStatus)
			}
		})
	}
}

func TestTaskHandlerComplete(t *testing.T) {
	userID := uuid.New()
	taskID := uuid.New()

	tests := []struct {
		name       string
		cmdErr     error
		wantStatus int
	}{
		{
			name:       "success",
			wantStatus: http.StatusNoContent,
		},
		{
			name:       "already completed",
			cmdErr:     domain.ErrTaskAlreadyCompleted,
			wantStatus: http.StatusConflict,
		},
		{
			name:       "not found",
			cmdErr:     domain.ErrTaskNotFound,
			wantStatus: http.StatusNotFound,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			mock := &mockTaskCommander{err: tc.cmdErr}
			h := NewTaskHandler(mock, nil, zerolog.Nop())

			req := httptest.NewRequest(http.MethodPost, "/api/v1/tasks/"+taskID.String()+"/complete", nil)
			req = withUserContext(req, userID)
			req = withChiParam(req, "id", taskID.String())

			rr := httptest.NewRecorder()
			h.Complete(rr, req)

			if rr.Code != tc.wantStatus {
				t.Errorf("status = %d, want %d", rr.Code, tc.wantStatus)
			}
		})
	}
}

func TestTaskHandlerDelete(t *testing.T) {
	taskID := uuid.New()
	userID := uuid.New()

	tests := []struct {
		name       string
		cmdErr     error
		wantStatus int
	}{
		{
			name:       "success",
			wantStatus: http.StatusNoContent,
		},
		{
			name:       "already deleted",
			cmdErr:     domain.ErrTaskAlreadyDeleted,
			wantStatus: http.StatusConflict,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			mock := &mockTaskCommander{err: tc.cmdErr}
			h := NewTaskHandler(mock, nil, zerolog.Nop())

			req := httptest.NewRequest(http.MethodDelete, "/api/v1/tasks/"+taskID.String(), nil)
			req = withUserContext(req, userID)
			req = withChiParam(req, "id", taskID.String())

			rr := httptest.NewRecorder()
			h.Delete(rr, req)

			if rr.Code != tc.wantStatus {
				t.Errorf("status = %d, want %d", rr.Code, tc.wantStatus)
			}
		})
	}
}

func TestTaskHandlerInvalidUUID(t *testing.T) {
	mock := &mockTaskCommander{}
	h := NewTaskHandler(mock, nil, zerolog.Nop())

	req := httptest.NewRequest(http.MethodPost, "/api/v1/tasks/not-a-uuid/complete", nil)
	req = withUserContext(req, uuid.New())
	req = withChiParam(req, "id", "not-a-uuid")

	rr := httptest.NewRecorder()
	h.Complete(rr, req)

	if rr.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want %d", rr.Code, http.StatusBadRequest)
	}
}

func TestTaskHandlerUpdate(t *testing.T) {
	userID := uuid.New()
	taskID := uuid.New()

	tests := []struct {
		name       string
		body       string
		cmdErr     error
		hasUser    bool
		hasTaskID  bool
		taskIDVal  string
		wantStatus int
	}{
		{
			name:       "success with title",
			body:       `{"title":"Updated title"}`,
			hasUser:    true,
			hasTaskID:  true,
			taskIDVal:  taskID.String(),
			wantStatus: http.StatusNoContent,
		},
		{
			name:       "success with priority",
			body:       `{"priority":2}`,
			hasUser:    true,
			hasTaskID:  true,
			taskIDVal:  taskID.String(),
			wantStatus: http.StatusNoContent,
		},
		{
			name:       "success with due_date",
			body:       `{"due_date":"2026-06-15"}`,
			hasUser:    true,
			hasTaskID:  true,
			taskIDVal:  taskID.String(),
			wantStatus: http.StatusNoContent,
		},
		{
			name:       "invalid JSON body",
			body:       `{bad`,
			hasUser:    true,
			hasTaskID:  true,
			taskIDVal:  taskID.String(),
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "no auth",
			body:       `{"title":"Updated title"}`,
			hasUser:    false,
			hasTaskID:  true,
			taskIDVal:  taskID.String(),
			wantStatus: http.StatusUnauthorized,
		},
		{
			name:       "not found",
			body:       `{"title":"Updated title"}`,
			cmdErr:     domain.ErrTaskNotFound,
			hasUser:    true,
			hasTaskID:  true,
			taskIDVal:  taskID.String(),
			wantStatus: http.StatusNotFound,
		},
		{
			name:       "invalid task UUID",
			body:       `{"title":"Updated title"}`,
			hasUser:    true,
			hasTaskID:  true,
			taskIDVal:  "not-a-uuid",
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "version conflict",
			body:       `{"title":"Updated title"}`,
			cmdErr:     domain.ErrVersionConflict,
			hasUser:    true,
			hasTaskID:  true,
			taskIDVal:  taskID.String(),
			wantStatus: http.StatusConflict,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			mock := &mockTaskCommander{err: tc.cmdErr}
			h := NewTaskHandler(mock, nil, zerolog.Nop())

			req := httptest.NewRequest(http.MethodPatch, "/api/v1/tasks/"+tc.taskIDVal, strings.NewReader(tc.body))
			if tc.hasUser {
				req = withUserContext(req, userID)
			}
			if tc.hasTaskID {
				req = withChiParam(req, "id", tc.taskIDVal)
			}

			rr := httptest.NewRecorder()
			h.Update(rr, req)

			if rr.Code != tc.wantStatus {
				t.Errorf("status = %d, want %d", rr.Code, tc.wantStatus)
			}
		})
	}
}

type taskUpdateRecorder struct {
	mockSyncCommander
	updates []domain.UpdateTask
}

func (m *taskUpdateRecorder) UpdateTask(_ context.Context, _, _ uuid.UUID, cmd domain.UpdateTask) error {
	m.updates = append(m.updates, cmd)
	return nil
}

func TestTaskUpdateViaRESTAndSync(t *testing.T) {
	userID, taskID, listID := uuid.New(), uuid.New(), uuid.New()
	date := time.Date(2026, 8, 10, 0, 0, 0, 0, time.UTC)
	dueTime := "09:30"
	tests := []struct {
		name string
		body string
		want domain.UpdateTask
	}{
		{
			name: "position only",
			body: `{"position":"aO"}`,
			want: domain.UpdateTask{Reorder: &domain.ReorderTask{Position: "aO"}},
		},
		{
			name: "reorder in the same edit as a rename",
			body: `{"title":"Edited","position":"b"}`,
			want: domain.UpdateTask{Title: &domain.UpdateTaskTitle{Title: "Edited"}, Reorder: &domain.ReorderTask{Position: "b"}},
		},
		{
			name: "move with a position",
			body: fmt.Sprintf(`{"list_id":%q,"position":"c"}`, listID),
			want: domain.UpdateTask{Move: &domain.MoveTask{ListID: &listID, Position: "c"}},
		},
		{
			name: "move without a position",
			body: fmt.Sprintf(`{"list_id":%q}`, listID),
			want: domain.UpdateTask{Move: &domain.MoveTask{ListID: &listID}},
		},
		{
			name: "set notes, schedule and priority together",
			body: `{"description":"Notes","due_date":"2026-08-10","due_time":"09:30","recurrence_rule":"weekly","priority":2}`,
			want: domain.UpdateTask{
				Description: &domain.UpdateTaskDescription{Description: "Notes"},
				DueDate:     &domain.UpdateTaskDueDate{DueDate: &date},
				DueTime:     &domain.UpdateTaskDueTime{DueTime: &dueTime},
				Recurrence:  &domain.UpdateTaskRecurrence{RecurrenceRule: domain.RecurrenceWeekly},
				Priority:    &domain.UpdateTaskPriority{Priority: domain.PriorityMedium},
			},
		},
		{
			name: "clear supplied fields and leave the title and list unchanged",
			body: `{"description":"","priority":0,"due_date":"","due_time":"","recurrence_rule":""}`,
			want: domain.UpdateTask{
				Description: &domain.UpdateTaskDescription{}, Priority: &domain.UpdateTaskPriority{},
				DueDate: &domain.UpdateTaskDueDate{}, DueTime: &domain.UpdateTaskDueTime{},
				Recurrence: &domain.UpdateTaskRecurrence{},
			},
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			cmds := &taskUpdateRecorder{}
			req := httptest.NewRequest(http.MethodPatch, "/api/v1/tasks/"+taskID.String(), strings.NewReader(tc.body))
			req = withChiParam(withUserContext(req, userID), "id", taskID.String())
			rr := httptest.NewRecorder()
			NewTaskHandler(cmds, nil, zerolog.Nop()).Update(rr, req)
			if rr.Code != http.StatusNoContent {
				t.Fatalf("PATCH returned %d: %s", rr.Code, rr.Body.String())
			}

			body := fmt.Sprintf(`{"operations":[{"type":"UpdateTask","aggregate_id":%q,"data":%s}]}`, taskID, tc.body)
			req = httptest.NewRequest(http.MethodPost, "/api/v1/sync", strings.NewReader(body))
			rr = httptest.NewRecorder()
			newTestSyncHandler(cmds).Sync(rr, withUserContext(req, userID))
			var resp syncResponse
			if rr.Code != http.StatusOK || json.Unmarshal(rr.Body.Bytes(), &resp) != nil || len(resp.FailedOps) > 0 {
				t.Fatalf("sync returned %d: %s", rr.Code, rr.Body.String())
			}
			if len(cmds.updates) != 2 {
				t.Fatalf("got %d updates, want one per request", len(cmds.updates))
			}
			for i, transport := range []string{"PATCH", "sync"} {
				got := cmds.updates[i]
				if tc.want.Move != nil && tc.want.Move.Position == "" {
					// The fallback position is generated at the time of each request.
					if got.Move == nil || got.Move.Position == "" {
						t.Errorf("%s: missing move or fallback position", transport)
						continue
					}
					got.Move.Position = ""
				}
				if !reflect.DeepEqual(got, tc.want) {
					t.Errorf("%s: got %+v, want %+v", transport, got, tc.want)
				}
			}
		})
	}
}

func TestTaskPatchTreatsNullAsOmitted(t *testing.T) {
	cmds := &mockTaskCommander{}
	req := httptest.NewRequest(http.MethodPatch, "/tasks", strings.NewReader(`{"due_date":null,"due_time":null,"list_id":null,"position":"b"}`))
	req = withChiParam(withUserContext(req, uuid.New()), "id", uuid.NewString())
	rr := httptest.NewRecorder()
	NewTaskHandler(cmds, nil, zerolog.Nop()).Update(rr, req)
	want := domain.UpdateTask{Reorder: &domain.ReorderTask{Position: "b"}}
	if rr.Code != http.StatusNoContent || !reflect.DeepEqual(cmds.lastCmd, want) {
		t.Fatalf("PATCH returned %d and dispatched %+v, want 204 and %+v", rr.Code, cmds.lastCmd, want)
	}
}

func TestTaskWritesRejectInvalidDatesBeforeDispatch(t *testing.T) {
	for _, method := range []string{http.MethodPost, http.MethodPatch} {
		t.Run(method, func(t *testing.T) {
			cmds := &mockTaskCommander{}
			h := NewTaskHandler(cmds, nil, zerolog.Nop())
			req := httptest.NewRequest(method, "/tasks", strings.NewReader(`{"title":"Partial","due_date":"2026-02-29"}`))
			req = withUserContext(req, uuid.New())
			rr := httptest.NewRecorder()
			if method == http.MethodPost {
				h.Create(rr, req)
			} else {
				h.Update(rr, withChiParam(req, "id", uuid.NewString()))
			}
			var response Error
			if rr.Code != http.StatusBadRequest || json.Unmarshal(rr.Body.Bytes(), &response) != nil ||
				response.Error != "invalid due_date format, expected YYYY-MM-DD" || cmds.lastCmd != nil {
				t.Fatalf("invalid date: status %d, body %q, command %T", rr.Code, rr.Body.String(), cmds.lastCmd)
			}
		})
	}
}

func TestCompleteSubtaskResponses(t *testing.T) {
	id, sid := uuid.NewString(), uuid.NewString()
	tests := []struct {
		name          string
		task, subtask string
		signedIn      bool
		cmdErr        error
		status        int
		message       string
	}{
		{"authenticate before parsing IDs", "bad", "bad", false, nil, http.StatusUnauthorized, "unauthorized"},
		{"invalid task", "bad", sid, true, nil, http.StatusBadRequest, "invalid id"},
		{"invalid subtask", id, "bad", true, nil, http.StatusBadRequest, "invalid sid"},
		{"missing subtask", id, sid, true, domain.ErrSubtaskNotFound, http.StatusNotFound, domain.ErrSubtaskNotFound.Error()},
		{"conflict", id, sid, true, domain.ErrVersionConflict, http.StatusConflict, domain.ErrVersionConflict.Error()},
		{"internal details stay private", id, sid, true, fmt.Errorf("storage unavailable"), http.StatusInternalServerError, "internal error"},
		{"completed", id, sid, true, nil, http.StatusNoContent, ""},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			cmds := &mockTaskCommander{err: tc.cmdErr}
			router := chi.NewRouter()
			router.Post("/tasks/{id}/subtasks/{sid}/complete", NewTaskHandler(cmds, nil, zerolog.Nop()).CompleteSubtask)
			req := httptest.NewRequest(http.MethodPost, "/tasks/"+tc.task+"/subtasks/"+tc.subtask+"/complete", nil)
			if tc.signedIn {
				req = withUserContext(req, uuid.New())
			}
			rr := httptest.NewRecorder()
			router.ServeHTTP(rr, req)

			if rr.Code != tc.status {
				t.Fatalf("status = %d, want %d", rr.Code, tc.status)
			}
			if tc.status == http.StatusNoContent {
				if rr.Body.Len() != 0 {
					t.Errorf("unexpected success body %q", rr.Body.String())
				}
			} else {
				var response Error
				if err := json.Unmarshal(rr.Body.Bytes(), &response); err != nil || response.Error != tc.message {
					t.Errorf("got %q, want error %q", rr.Body.String(), tc.message)
				}
			}
			if tc.status == http.StatusBadRequest || tc.status == http.StatusUnauthorized {
				if cmds.lastCmd != nil {
					t.Error("invalid request dispatched a command")
				}
			} else if cmd, ok := cmds.lastCmd.(domain.CompleteSubtask); !ok || cmd.SubtaskID.String() != sid {
				t.Error("expected a completion for the requested subtask")
			}
		})
	}
}

func TestTaskHandlerCreateSubtask(t *testing.T) {
	taskID := uuid.New()

	tests := []struct {
		name       string
		body       string
		cmdErr     error
		wantStatus int
	}{
		{
			name:       "success",
			body:       `{"title":"Sub item","position":"a"}`,
			wantStatus: http.StatusCreated,
		},
		{
			name:       "empty title",
			body:       `{"title":"","position":"a"}`,
			cmdErr:     domain.ErrEmptyTitle,
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			mock := &mockTaskCommander{err: tc.cmdErr}
			h := NewTaskHandler(mock, nil, zerolog.Nop())

			req := httptest.NewRequest(http.MethodPost, "/api/v1/tasks/"+taskID.String()+"/subtasks", strings.NewReader(tc.body))
			req = withUserContext(req, uuid.New())
			req = withChiParam(req, "id", taskID.String())

			rr := httptest.NewRecorder()
			h.CreateSubtask(rr, req)

			if rr.Code != tc.wantStatus {
				t.Errorf("status = %d, want %d", rr.Code, tc.wantStatus)
			}
		})
	}
}

func (m *mockTaskCommander) UpdateTask(_ context.Context, _, _ uuid.UUID, cmd domain.UpdateTask) error {
	m.lastCmd = cmd
	return m.err
}
