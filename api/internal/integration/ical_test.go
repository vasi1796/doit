//go:build integration

package integration_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/vasi1796/doit/internal/domain"
	"github.com/vasi1796/doit/internal/handler"
)

func TestCalendarFeedDates(t *testing.T) {
	h := setupHarness(t)
	ctx := t.Context()
	if _, err := h.pool.Exec(ctx, "INSERT INTO ical_tokens (user_id, token) VALUES ($1, 'fixture')", h.userID); err != nil {
		t.Fatal(err)
	}
	due := time.Date(2027, 1, 30, 0, 0, 0, 0, time.UTC)
	clock := "09:45"
	monthly := uuid.New()
	for _, cmd := range []domain.CreateTask{
		{TaskID: monthly, UserID: h.userID, Title: "Rent", Position: "a", DueDate: &due, RecurrenceRule: domain.RecurrenceMonthly},
		{TaskID: uuid.New(), UserID: h.userID, Title: "Call", Position: "b", DueDate: &due, DueTime: &clock, RecurrenceRule: domain.RecurrenceWeekly},
		{TaskID: uuid.New(), UserID: h.userID, Title: "Undated", Position: "c"},
	} {
		if err := h.cmdHandler.CreateTask(ctx, cmd); err != nil {
			t.Fatal(err)
		}
	}
	h.flushOutbox(t)
	h.drainProjections(t)

	router := chi.NewRouter()
	router.Get("/ical/{token}/calendar.ics", handler.NewICalHandler(h.pool, h.logger, "").ServeCalendar)
	get := func(token string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/ical/"+token+"/calendar.ics", nil))
		return rec
	}
	if rec := get("unknown"); rec.Code != http.StatusNotFound || strings.Contains(rec.Body.String(), "Rent") {
		t.Fatal("unknown token should be rejected")
	}
	rec := get("fixture")
	if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/calendar") {
		t.Fatalf("calendar request returned %d, want a calendar", rec.Code)
	}
	body := rec.Body.String()
	if strings.Count(body, "BEGIN:VEVENT") != 3 || strings.Contains(body, "Undated") {
		t.Fatal("expected only the January and February series and the weekly call")
	}
	for _, line := range []string{
		"UID:" + monthly.String() + "@doit",
		"UID:" + monthly.String() + "-20270228@doit",
		"DTSTART;VALUE=DATE:20270130", "DTSTART;VALUE=DATE:20270228",
		"RRULE:FREQ=MONTHLY;COUNT=1", "RRULE:FREQ=MONTHLY",
		"DTSTART:20270130T094500Z", "RRULE:FREQ=WEEKLY",
	} {
		if strings.Count(body, line+"\r\n") != 1 {
			t.Errorf("expected one %q line in calendar", line)
		}
	}
}
