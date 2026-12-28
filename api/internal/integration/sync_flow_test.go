//go:build integration

package integration_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/vasi1796/doit/internal/auth"
	"github.com/vasi1796/doit/internal/domain"
	"github.com/vasi1796/doit/internal/eventstore"
	"github.com/vasi1796/doit/internal/handler"
	"github.com/vasi1796/doit/internal/hlc"
)

func TestSyncPushFlow(t *testing.T) {
	// Full pipeline: POST /api/v1/sync with batched CreateTask →
	// CommandHandler writes events + outbox → outbox poller → RabbitMQ →
	// projection worker updates read model → task appears.
	h := setupHarness(t)
	ctx := context.Background()
	syncHandler := handler.NewSyncHandler(h.cmdHandler, h.store, h.clock, h.pool, h.logger)

	taskID := uuid.New()
	dueDate := "2026-05-15"

	// Build sync request with a CreateTask operation
	reqBody := map[string]any{
		"operations": []map[string]any{
			{
				"type":         "CreateTask",
				"aggregate_id": taskID.String(),
				"data": map[string]any{
					"title":    "Sync test task",
					"priority": 1,
					"position": "a",
					"due_date": dueDate,
				},
				"hlc_time":    time.Now().UnixMilli(),
				"hlc_counter": 0,
			},
		},
		"cursor": nil,
	}

	body, err := json.Marshal(reqBody)
	if err != nil {
		t.Fatalf("marshal request: %v", err)
	}

	// Create HTTP request with user ID in context (simulates JWT middleware)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/sync", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(auth.WithUserID(req.Context(), h.userID))

	rr := httptest.NewRecorder()
	syncHandler.Sync(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("sync returned %d: %s", rr.Code, rr.Body.String())
	}

	// Parse response — check no failed ops
	var resp struct {
		Cursor    map[string]any `json:"cursor"`
		Events    []any          `json:"events"`
		FailedOps []int          `json:"failed_ops"`
	}
	if err := json.NewDecoder(rr.Body).Decode(&resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(resp.FailedOps) > 0 {
		t.Fatalf("sync had failed ops: %v", resp.FailedOps)
	}

	// Verify events were stored in event store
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

	// Flush outbox → RabbitMQ
	h.flushOutbox(t)

	// Drain projections → read model
	projected := h.drainProjections(t)
	if projected != 1 {
		t.Fatalf("expected 1 projected event, got %d", projected)
	}

	// Verify task in read model
	var title string
	var priority domain.Priority
	var readDueDate *time.Time
	err = h.pool.QueryRow(ctx,
		`SELECT title, priority, due_date FROM tasks WHERE id = $1 AND user_id = $2`,
		taskID, h.userID,
	).Scan(&title, &priority, &readDueDate)
	if err != nil {
		t.Fatalf("reading task from read model: %v", err)
	}

	if title != "Sync test task" {
		t.Errorf("title = %q, want %q", title, "Sync test task")
	}
	if priority != domain.PriorityLow {
		t.Errorf("priority = %d, want %d", priority, domain.PriorityLow)
	}
	if readDueDate == nil || readDueDate.Format("2006-01-02") != dueDate {
		t.Errorf("due_date = %v, want %s", readDueDate, dueDate)
	}
}

func TestSyncPullAfterBatchedRecurringCompletions(t *testing.T) {
	h := setupHarness(t)
	ctx := context.Background()
	syncHandler := handler.NewSyncHandler(h.cmdHandler, h.store, h.clock,
		h.pool, h.logger)
	type cursor struct {
		Time    int64 `json:"hlc_time"`
		Counter int   `json:"hlc_counter"`
	}
	var since cursor
	sync := func(ops []map[string]any) []eventstore.Event {
		t.Helper()
		body, err := json.Marshal(map[string]any{"operations": ops, "cursor": since})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "/api/v1/sync", bytes.NewReader(body))
		rr := httptest.NewRecorder()
		syncHandler.Sync(rr, req.WithContext(auth.WithUserID(ctx, h.userID)))
		var resp struct {
			Cursor cursor             `json:"cursor"`
			Events []eventstore.Event `json:"events"`
			Failed []int              `json:"failed_ops"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil || rr.Code != http.StatusOK || len(resp.Failed) != 0 {
			t.Fatalf("sync failed: %v, status %d, failed ops %v", err, rr.Code, resp.Failed)
		}
		since = resp.Cursor
		return resp.Events
	}

	var ops []map[string]any
	now := time.Now().UTC().Truncate(time.Millisecond)
	for _, title := range []string{"Plants", "Bins"} {
		id := uuid.New()
		if err := h.cmdHandler.CreateTask(ctx, domain.CreateTask{
			TaskID: id, UserID: h.userID, Title: title, Position: title,
			DueDate: &now, RecurrenceRule: domain.RecurrenceDaily,
		}); err != nil {
			t.Fatal(err)
		}
		ops = append(ops, map[string]any{
			"type": "CompleteTask", "aggregate_id": id, "hlc_time": now.Add(time.Second).UnixMilli(),
		})
	}
	sync(nil)
	sync(ops)
	h.flushOutbox(t)
	// The worker has its own clock, behind the API's client-adjusted HLC.
	h.cmdHandler = domain.NewCommandHandler(h.store, h.pool, hlc.NewWithSource(func() time.Time { return now }))
	h.drainRecurring(t)
	got := sync(nil)
	if len(got) != 4 {
		t.Fatalf("pull returned %d events, want both next occurrences and recurrence rules", len(got))
	}
	for i := 0; i < len(got); i += 2 {
		if got[i].EventType != eventstore.EventTaskCreated || got[i+1].EventType != eventstore.EventTaskRecurrenceUpdated || got[i].AggregateID != got[i+1].AggregateID {
			t.Fatalf("missing create/rule pair at %d", i)
		}
	}
	if more := sync(nil); len(more) != 0 {
		t.Fatalf("idle poll replayed %d events", len(more))
	}
}

func TestSyncRetryAndAtomicEdit(t *testing.T) {
	h := setupHarness(t)
	ctx := context.Background()
	syncHandler := handler.NewSyncHandler(h.cmdHandler, h.store, h.clock, h.pool, h.logger)
	id := uuid.New()
	send := func(opID uuid.UUID, kind string, data map[string]any, wantFailure bool) {
		t.Helper()
		body, err := json.Marshal(map[string]any{"operations": []any{map[string]any{
			"operation_id": opID, "aggregate_id": id, "type": kind, "data": data,
		}}})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "/api/v1/sync", bytes.NewReader(body))
		rr := httptest.NewRecorder()
		syncHandler.Sync(rr, req.WithContext(auth.WithUserID(req.Context(), h.userID)))
		var resp struct {
			Failed []int `json:"failed_ops"`
		}
		if rr.Code != 200 || json.Unmarshal(rr.Body.Bytes(), &resp) != nil || (len(resp.Failed) > 0) != wantFailure {
			t.Fatalf("unexpected sync response %s", rr.Body.String())
		}
	}
	create, edit := uuid.New(), uuid.New()
	for range 2 {
		send(create, "CreateTask", map[string]any{"title": "Initial", "position": "a"}, false)
		send(edit, "UpdateTask", map[string]any{"title": "Saved", "description": "Notes"}, false)
	}
	send(uuid.New(), "UpdateTask", map[string]any{"title": "Partial", "due_time": "invalid"}, true)
	send(uuid.New(), "UpdateTask", map[string]any{"title": "Partial", "description": false}, true)
	send(uuid.New(), "UpdateTask", map[string]any{"title": "Partial", "priority": 1.5}, true)
	events, err := h.store.LoadByAggregate(ctx, id)
	if err != nil || len(events) != 3 {
		t.Fatalf("got %d events, want 3, err %v", len(events), err)
	}
	h.flushOutbox(t)
	if n := h.drainProjections(t); n != 3 {
		t.Fatalf("projected %d events", n)
	}
	var title string
	var version int
	if err := h.pool.QueryRow(ctx, `SELECT data->>'title',version FROM aggregate_snapshots WHERE aggregate_id=$1 AND user_id=$2`, id, h.userID).Scan(&title, &version); err != nil || title != "Saved" || version != 3 {
		t.Fatalf("snapshot %q v%d: %v", title, version, err)
	}
}
