package handler

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rs/zerolog"
)

// ICalHandler manages iCal calendar feed endpoints.
type ICalHandler struct {
	pool    *pgxpool.Pool
	logger  zerolog.Logger
	baseURL string
}

func NewICalHandler(pool *pgxpool.Pool, logger zerolog.Logger, baseURL string) *ICalHandler {
	return &ICalHandler{pool: pool, logger: logger, baseURL: baseURL}
}

// ServeCalendar handles GET /ical/{token}/calendar.ics (unauthenticated, token-based).
func (h *ICalHandler) ServeCalendar(w http.ResponseWriter, r *http.Request) {
	token := chi.URLParam(r, "token")
	if token == "" {
		writeError(w, h.logger, http.StatusBadRequest, "missing token")
		return
	}

	// Look up user by token
	var userID uuid.UUID
	err := h.pool.QueryRow(r.Context(),
		`SELECT user_id FROM ical_tokens WHERE token = $1`, token,
	).Scan(&userID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, h.logger, http.StatusNotFound, "invalid token")
			return
		}
		h.logger.Error().Err(err).Msg("ical: failed to look up token")
		writeError(w, h.logger, http.StatusInternalServerError, "internal error")
		return
	}

	// Query tasks with due dates that are not deleted and not completed
	rows, err := h.pool.Query(r.Context(),
		`SELECT id, title, description, due_date, to_char(due_time, 'HH24:MI'), recurrence_rule, updated_at
		 FROM tasks
		 WHERE user_id = $1 AND is_deleted = false AND is_completed = false AND due_date IS NOT NULL`,
		userID,
	)
	if err != nil {
		h.logger.Error().Err(err).Msg("ical: failed to query tasks")
		writeError(w, h.logger, http.StatusInternalServerError, "internal error")
		return
	}
	defer rows.Close()

	type icalTask struct {
		ID             uuid.UUID
		Title          string
		Description    sql.NullString
		DueDate        time.Time
		DueTime        sql.NullString
		RecurrenceRule sql.NullString
		UpdatedAt      time.Time
	}

	var tasks []icalTask
	for rows.Next() {
		var t icalTask
		if err := rows.Scan(&t.ID, &t.Title, &t.Description, &t.DueDate, &t.DueTime, &t.RecurrenceRule, &t.UpdatedAt); err != nil {
			h.logger.Error().Err(err).Msg("ical: failed to scan task row")
			writeError(w, h.logger, http.StatusInternalServerError, "internal error")
			return
		}
		tasks = append(tasks, t)
	}
	if err := rows.Err(); err != nil {
		h.logger.Error().Err(err).Msg("ical: error iterating task rows")
		writeError(w, h.logger, http.StatusInternalServerError, "internal error")
		return
	}

	// Generate iCal output
	w.Header().Set("Content-Type", "text/calendar; charset=utf-8")
	w.Header().Set("Content-Disposition", "inline; filename=\"doit.ics\"")
	w.WriteHeader(http.StatusOK)

	var b strings.Builder
	b.WriteString("BEGIN:VCALENDAR\r\n")
	b.WriteString("VERSION:2.0\r\n")
	b.WriteString("PRODID:-//DoIt//DoIt Task Manager//EN\r\n")
	b.WriteString("METHOD:PUBLISH\r\n")
	b.WriteString("X-WR-CALNAME:DoIt Tasks\r\n")

	for _, t := range tasks {
		for i, series := range calendarSeries(t.DueDate, t.RecurrenceRule.String) {
			uid := t.ID.String()
			if i > 0 {
				uid += "-" + series.start.Format("20060102")
			}
			b.WriteString("BEGIN:VEVENT\r\n")
			fmt.Fprintf(&b, "UID:%s@doit\r\n", uid)
			fmt.Fprintf(&b, "SUMMARY:%s\r\n", escapeICalText(t.Title))
			if t.Description.Valid && t.Description.String != "" {
				fmt.Fprintf(&b, "DESCRIPTION:%s\r\n", escapeICalText(t.Description.String))
			}

			b.WriteString(calendarStart(series.start, t.DueTime))
			stamp := t.UpdatedAt.UTC().Format("20060102T150405Z")
			fmt.Fprintf(&b, "DTSTAMP:%s\r\nLAST-MODIFIED:%s\r\n", stamp, stamp)
			if series.rule != "" {
				fmt.Fprintf(&b, "RRULE:%s\r\n", series.rule)
			}
			b.WriteString("END:VEVENT\r\n")
		}
	}

	b.WriteString("END:VCALENDAR\r\n")

	if _, err := w.Write([]byte(b.String())); err != nil {
		h.logger.Error().Err(err).Msg("ical: failed to write response")
	}
}

// GenerateToken handles POST /api/v1/ical/token — generates a new iCal feed token.
func (h *ICalHandler) GenerateToken(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, h.logger, r)
	if !ok {
		return
	}

	// Generate 32 random bytes, hex-encoded (64 chars)
	tokenBytes := make([]byte, 32)
	if _, err := rand.Read(tokenBytes); err != nil {
		h.logger.Error().Err(err).Msg("ical: failed to generate random token")
		writeError(w, h.logger, http.StatusInternalServerError, "failed to generate token")
		return
	}
	token := hex.EncodeToString(tokenBytes)

	// Upsert token
	_, err := h.pool.Exec(r.Context(),
		`INSERT INTO ical_tokens (user_id, token)
		 VALUES ($1, $2)
		 ON CONFLICT (user_id) DO UPDATE SET token = EXCLUDED.token, created_at = NOW()`,
		userID, token,
	)
	if err != nil {
		h.logger.Error().Err(err).Msg("ical: failed to upsert token")
		writeError(w, h.logger, http.StatusInternalServerError, "failed to generate token")
		return
	}

	// Build the feed URL
	base := h.resolveBaseURL(r)
	feedURL := fmt.Sprintf("%s/ical/%s/calendar.ics", base, token)

	h.logger.Info().Str("user_id", userID.String()).Msg("ical token generated")
	writeJSON(w, h.logger, http.StatusOK, map[string]string{"url": feedURL})
}

// RevokeToken handles DELETE /api/v1/ical/token — revokes the user's iCal feed token.
func (h *ICalHandler) RevokeToken(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, h.logger, r)
	if !ok {
		return
	}

	_, err := h.pool.Exec(r.Context(),
		`DELETE FROM ical_tokens WHERE user_id = $1`, userID,
	)
	if err != nil {
		h.logger.Error().Err(err).Msg("ical: failed to delete token")
		writeError(w, h.logger, http.StatusInternalServerError, "failed to revoke token")
		return
	}

	w.WriteHeader(http.StatusNoContent)
}

// GetTokenStatus handles GET /api/v1/ical/token — checks if a token exists.
func (h *ICalHandler) GetTokenStatus(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, h.logger, r)
	if !ok {
		return
	}

	var token string
	var createdAt time.Time
	err := h.pool.QueryRow(r.Context(),
		`SELECT token, created_at FROM ical_tokens WHERE user_id = $1`, userID,
	).Scan(&token, &createdAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeJSON(w, h.logger, http.StatusOK, map[string]any{"enabled": false})
			return
		}
		h.logger.Error().Err(err).Msg("ical: failed to check token status")
		writeError(w, h.logger, http.StatusInternalServerError, "failed to check token status")
		return
	}

	base := h.resolveBaseURL(r)
	feedURL := fmt.Sprintf("%s/ical/%s/calendar.ics", base, token)

	writeJSON(w, h.logger, http.StatusOK, map[string]any{
		"enabled":    true,
		"url":        feedURL,
		"created_at": createdAt.Format(time.RFC3339),
	})
}

// resolveBaseURL returns the base URL for building feed URLs.
func (h *ICalHandler) resolveBaseURL(r *http.Request) string {
	if h.baseURL != "" {
		return strings.TrimRight(h.baseURL, "/")
	}
	scheme := "https"
	return fmt.Sprintf("%s://%s", scheme, r.Host)
}

// escapeICalText escapes special characters in iCal text fields.
func escapeICalText(s string) string {
	s = strings.ReplaceAll(s, "\\", "\\\\")
	s = strings.ReplaceAll(s, ";", "\\;")
	s = strings.ReplaceAll(s, ",", "\\,")
	s = strings.ReplaceAll(s, "\n", "\\n")
	s = strings.ReplaceAll(s, "\r", "")
	return s
}

// formatICalDate converts a "2006-01-02" date string to iCal DATE format "20060102".
func formatICalDate(dateStr string) string {
	return strings.ReplaceAll(dateStr, "-", "")
}

// parseDateAndTime parses a date string "2006-01-02" and time string "HH:MM" into a time.Time.
func parseDateAndTime(dateStr, timeStr string) (time.Time, error) {
	combined := dateStr + "T" + timeStr
	t, err := time.Parse("2006-01-02T15:04", combined)
	if err != nil {
		return time.Time{}, fmt.Errorf("parsing date+time: %w", err)
	}
	return t, nil
}

func calendarStart(date time.Time, clock sql.NullString) string {
	day := date.Format(time.DateOnly)
	if clock.Valid {
		if start, err := parseDateAndTime(day, clock.String); err == nil {
			return "DTSTART:" + start.UTC().Format("20060102T150405Z") + "\r\n"
		}
	}
	return "DTSTART;VALUE=DATE:" + formatICalDate(day) + "\r\n"
}

type icalSeries struct {
	start time.Time
	rule  string
}

// RFC 5545 skips invalid dates. End the current monthly series just before
// a shorter month and start another on its last day. The day can only
// decrease (31, 30, 29, 28), so at most four series cover the full schedule.
func calendarSeries(start time.Time, recurrence string) []icalSeries {
	rule := mapRecurrenceToRRule(recurrence)
	var series []icalSeries
	for rule == "FREQ=MONTHLY" && start.Day() > 28 {
		for count := 1; ; count++ {
			last := time.Date(start.Year(), start.Month()+time.Month(count)+1, 0, 0, 0, 0, 0, start.Location())
			if last.Day() >= start.Day() {
				continue
			}
			series = append(series, icalSeries{start, fmt.Sprintf("%s;COUNT=%d", rule, count)})
			start = last
			break
		}
	}
	return append(series, icalSeries{start, rule})
}

// mapRecurrenceToRRule maps DoIt recurrence rules to iCal RRULE values.
func mapRecurrenceToRRule(rule string) string {
	switch strings.ToLower(rule) {
	case "daily":
		return "FREQ=DAILY"
	case "weekly":
		return "FREQ=WEEKLY"
	case "monthly":
		return "FREQ=MONTHLY"
	case "yearly":
		return "FREQ=YEARLY"
	default:
		return ""
	}
}
