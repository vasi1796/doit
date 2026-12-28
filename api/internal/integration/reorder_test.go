//go:build integration

package integration_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/vasi1796/doit/internal/auth"
	"github.com/vasi1796/doit/internal/domain"
	"github.com/vasi1796/doit/internal/eventstore"
	"github.com/vasi1796/doit/internal/handler"
)

func TestReorderTaskSyncsPosition(t *testing.T) {
	// Full pipeline: create two tasks → sync a position-only update →
	// outbox → RabbitMQ → projection worker → verify position changed in read model.
	h := setupHarness(t)
	ctx := context.Background()

	// Create two tasks with known positions
	task1ID := uuid.New()
	task2ID := uuid.New()

	for _, tc := range []struct {
		id  uuid.UUID
		pos string
	}{
		{task1ID, "a"},
		{task2ID, "b"},
	} {
		if err := h.cmdHandler.CreateTask(ctx, domain.CreateTask{
			TaskID:   tc.id,
			UserID:   h.userID,
			Title:    "Task " + tc.pos,
			Priority: domain.PriorityNone,
			Position: tc.pos,
		}); err != nil {
			t.Fatalf("CreateTask %s: %v", tc.pos, err)
		}
	}

	// Flush and project creation events
	h.flushOutbox(t)
	h.drainProjections(t)
	h.drainRecurring(t)

	// Verify initial positions
	var pos1Before, pos2Before string
	if err := h.pool.QueryRow(ctx, `SELECT position FROM tasks WHERE id = $1 AND user_id = $2`, task1ID, h.userID).Scan(&pos1Before); err != nil {
		t.Fatalf("reading task1 position: %v", err)
	}
	if pos1Before != "a" {
		t.Fatalf("task1 position = %q, want %q", pos1Before, "a")
	}

	// Sync a position-only update for task1 (reorder it after task2)
	syncHandler := handler.NewSyncHandler(h.cmdHandler, h.store, h.clock, h.pool, h.logger)

	reqBody := map[string]any{
		"operations": []map[string]any{
			{
				"type":         "UpdateTask",
				"aggregate_id": task1ID.String(),
				"data":         map[string]any{"position": "c"},
				"hlc_time":     time.Now().UnixMilli(),
				"hlc_counter":  0,
			},
		},
	}
	body, _ := json.Marshal(reqBody)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/sync", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(auth.WithUserID(req.Context(), h.userID))
	rr := httptest.NewRecorder()
	syncHandler.Sync(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("sync returned %d: %s", rr.Code, rr.Body.String())
	}

	// Flush outbox and drain projections
	h.flushOutbox(t)
	h.drainProjections(t)

	// Verify task1 position changed in read model
	var pos1After string
	if err := h.pool.QueryRow(ctx, `SELECT position FROM tasks WHERE id = $1 AND user_id = $2`, task1ID, h.userID).Scan(&pos1After); err != nil {
		t.Fatalf("reading task1 position after reorder: %v", err)
	}
	if pos1After != "c" {
		t.Errorf("task1 position after reorder = %q, want %q", pos1After, "c")
	}

	// Verify task2 position unchanged
	if err := h.pool.QueryRow(ctx, `SELECT position FROM tasks WHERE id = $1 AND user_id = $2`, task2ID, h.userID).Scan(&pos2Before); err != nil {
		t.Fatalf("reading task2 position: %v", err)
	}
	if pos2Before != "b" {
		t.Errorf("task2 position = %q, want %q", pos2Before, "b")
	}
}

func TestTaskPatchReorderReachesSyncAndProjection(t *testing.T) {
	h := setupHarness(t)
	ctx := auth.WithUserID(t.Context(), h.userID)
	id, list := uuid.New(), uuid.New()
	if err := h.cmdHandler.CreateTask(ctx, domain.CreateTask{TaskID: id, UserID: h.userID, Title: "Plan", Position: "a"}); err != nil {
		t.Fatal(err)
	}
	if err := h.cmdHandler.CreateList(ctx, domain.CreateList{ListID: list, UserID: h.userID, Name: "Work", Position: "a"}); err != nil {
		t.Fatal(err)
	}

	router := chi.NewRouter()
	router.Patch("/api/v1/tasks/{id}", handler.NewTaskHandler(h.cmdHandler, h.pool, h.logger).Update)
	router.Post("/api/v1/sync", handler.NewSyncHandler(h.cmdHandler, h.store, h.clock, h.pool, h.logger).Sync)
	// The list is already in the event stream, but the projection may lag.
	for _, body := range []string{fmt.Sprintf(`{"list_id":%q}`, list), `{"position":"aO"}`} {
		req := httptest.NewRequestWithContext(ctx, http.MethodPatch, "/api/v1/tasks/"+id.String(), strings.NewReader(body))
		rr := httptest.NewRecorder()
		router.ServeHTTP(rr, req)
		if rr.Code != http.StatusNoContent {
			t.Fatalf("PATCH returned %d: %s", rr.Code, rr.Body.String())
		}
	}

	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/v1/sync", strings.NewReader(`{"cursor":{}}`))
	rr := httptest.NewRecorder()
	router.ServeHTTP(rr, req)
	var resp struct {
		Events []eventstore.Event `json:"events"`
	}
	if rr.Code != http.StatusOK || json.Unmarshal(rr.Body.Bytes(), &resp) != nil || len(resp.Events) != 4 {
		t.Fatalf("sync returned %d with %d events, want 200 and four events", rr.Code, len(resp.Events))
	}
	move, reorder := resp.Events[2], resp.Events[3]
	var payload domain.TaskReorderedPayload
	if move.EventType != eventstore.EventTaskMoved || reorder.EventType != eventstore.EventTaskReordered ||
		reorder.AggregateID != id || reorder.Version != 3 || json.Unmarshal(reorder.Data, &payload) != nil || payload.Position != "aO" {
		t.Fatal("expected a move followed by a position-only event for the same task")
	}

	h.flushOutbox(t)
	h.drainProjections(t)
	var position string
	var listID uuid.UUID
	if err := h.pool.QueryRow(ctx, "SELECT position, list_id FROM tasks WHERE id=$1 AND user_id=$2", id, h.userID).Scan(&position, &listID); err != nil {
		t.Fatal(err)
	}
	if position != "aO" || listID != list {
		t.Errorf("projected position %q, list %s, want aO in %s", position, listID, list)
	}
}
