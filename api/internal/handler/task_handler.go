package handler

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rs/zerolog"

	"github.com/vasi1796/doit/internal/domain"
)

// TaskCommander is the interface the task handler needs from the domain.
type TaskCommander interface {
	CreateTask(ctx context.Context, cmd domain.CreateTask) error
	UpdateTask(ctx context.Context, id, userID uuid.UUID, cmd domain.UpdateTask) error
	CompleteTask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd domain.CompleteTask) error
	UncompleteTask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd domain.UncompleteTask) error
	DeleteTask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd domain.DeleteTask) error
	RestoreTask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd domain.RestoreTask) error
	AddLabel(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd domain.AddLabel) error
	RemoveLabel(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd domain.RemoveLabel) error
	CreateSubtask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd domain.CreateSubtask) error
	CompleteSubtask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd domain.CompleteSubtask) error
	UncompleteSubtask(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd domain.UncompleteSubtask) error
	UpdateSubtaskTitle(ctx context.Context, aggregateID uuid.UUID, userID uuid.UUID, cmd domain.UpdateSubtaskTitle) error
}

type TaskHandler struct {
	cmds   TaskCommander
	pool   *pgxpool.Pool
	logger zerolog.Logger
}

func NewTaskHandler(cmds TaskCommander, pool *pgxpool.Pool, logger zerolog.Logger) *TaskHandler {
	return &TaskHandler{cmds: cmds, pool: pool, logger: logger}
}

// Authenticate before parsing the task ID, including on nested routes.
func (h *TaskHandler) taskIDs(w http.ResponseWriter, r *http.Request) (taskID, userID uuid.UUID, ok bool) {
	userID, ok = requireUserID(w, h.logger, r)
	if !ok {
		return uuid.Nil, uuid.Nil, false
	}
	taskID, ok = parseUUID(w, h.logger, r, "id")
	return taskID, userID, ok
}

// Request and response types are generated from api/openapi.yaml
// in openapi_types.gen.go. Do not define them here.

// Create handles POST /api/v1/tasks
func (h *TaskHandler) Create(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, h.logger, r)
	if !ok {
		return
	}

	var req CreateTaskRequest
	if !readJSON(w, h.logger, r, &req) {
		return
	}

	dueDate, err := parseTaskDueDate(req.DueDate)
	if mapDomainError(w, h.logger, err) {
		return
	}

	var description string
	if req.Description != nil {
		description = *req.Description
	}

	taskID := uuid.New()
	cmd := domain.CreateTask{
		TaskID:      taskID,
		UserID:      userID,
		Title:       req.Title,
		Description: description,
		Priority:    domain.Priority(req.Priority),
		DueDate:     dueDate,
		DueTime:     req.DueTime,
		ListID:      req.ListId,
		Position:    req.Position,
	}

	if mapDomainError(w, h.logger, h.cmds.CreateTask(r.Context(), cmd)) {
		return
	}

	writeJSON(w, h.logger, http.StatusCreated, map[string]string{"id": taskID.String()})
}

var errInvalidDueDate = errors.New("invalid due_date format, expected YYYY-MM-DD")

func parseTaskDueDate(value *string) (*time.Time, error) {
	if value == nil || *value == "" {
		return nil, nil
	}
	date, err := time.Parse(time.DateOnly, *value)
	if err != nil {
		return nil, errInvalidDueDate
	}
	return &date, nil
}

// Update handles PATCH /api/v1/tasks/{id}
func (h *TaskHandler) Update(w http.ResponseWriter, r *http.Request) {
	taskID, userID, ok := h.taskIDs(w, r)
	if !ok {
		return
	}
	var req UpdateTaskRequest
	if !readJSON(w, h.logger, r, &req) {
		return
	}

	patch, err := taskUpdateCommand(req, req.ListId != nil)
	if mapDomainError(w, h.logger, err) {
		return
	}
	writeCommandResult(w, h.logger, h.cmds.UpdateTask(r.Context(), taskID, userID, patch))
}

// Sync can explicitly move a task to Inbox with a null list ID. REST
// treats a null ID as omitted, so each caller supplies the field presence.
func taskUpdateCommand(req UpdateTaskRequest, listProvided bool) (domain.UpdateTask, error) {
	var patch domain.UpdateTask
	if req.Title != nil {
		patch.Title = &domain.UpdateTaskTitle{Title: *req.Title}
	}
	if req.Description != nil {
		patch.Description = &domain.UpdateTaskDescription{Description: *req.Description}
	}
	if req.Priority != nil {
		patch.Priority = &domain.UpdateTaskPriority{Priority: domain.Priority(*req.Priority)}
	}
	if req.DueDate != nil {
		dueDate, err := parseTaskDueDate(req.DueDate)
		if err != nil {
			return domain.UpdateTask{}, err
		}
		patch.DueDate = &domain.UpdateTaskDueDate{DueDate: dueDate}
	}
	if req.DueTime != nil {
		patch.DueTime = &domain.UpdateTaskDueTime{}
		if *req.DueTime != "" {
			patch.DueTime.DueTime = req.DueTime
		}
	}
	if req.RecurrenceRule != nil {
		patch.Recurrence = &domain.UpdateTaskRecurrence{RecurrenceRule: domain.RecurrenceRule(*req.RecurrenceRule)}
	}
	var position string
	if req.Position != nil {
		position = *req.Position
	}
	if listProvided {
		if position == "" {
			// Existing clients can specify a destination without a position.
			position = strconv.FormatInt(time.Now().UnixMilli(), 10)
		}
		patch.Move = &domain.MoveTask{ListID: req.ListId, Position: position}
	} else if position != "" {
		patch.Reorder = &domain.ReorderTask{Position: position}
	}
	return patch, nil
}

// Delete handles DELETE /api/v1/tasks/{id}
func (h *TaskHandler) Delete(w http.ResponseWriter, r *http.Request) {
	taskID, userID, ok := h.taskIDs(w, r)
	if !ok {
		return
	}

	err := h.cmds.DeleteTask(r.Context(), taskID, userID, domain.DeleteTask{
		DeletedAt: time.Now().UTC(),
	})
	writeCommandResult(w, h.logger, err)
}

// Restore handles POST /api/v1/tasks/{id}/restore
func (h *TaskHandler) Restore(w http.ResponseWriter, r *http.Request) {
	taskID, userID, ok := h.taskIDs(w, r)
	if !ok {
		return
	}

	err := h.cmds.RestoreTask(r.Context(), taskID, userID, domain.RestoreTask{})
	writeCommandResult(w, h.logger, err)
}

// Complete handles POST /api/v1/tasks/{id}/complete
func (h *TaskHandler) Complete(w http.ResponseWriter, r *http.Request) {
	taskID, userID, ok := h.taskIDs(w, r)
	if !ok {
		return
	}

	err := h.cmds.CompleteTask(r.Context(), taskID, userID, domain.CompleteTask{
		CompletedAt: time.Now().UTC(),
	})
	writeCommandResult(w, h.logger, err)
}

// Uncomplete handles POST /api/v1/tasks/{id}/uncomplete
func (h *TaskHandler) Uncomplete(w http.ResponseWriter, r *http.Request) {
	taskID, userID, ok := h.taskIDs(w, r)
	if !ok {
		return
	}

	err := h.cmds.UncompleteTask(r.Context(), taskID, userID, domain.UncompleteTask{})
	writeCommandResult(w, h.logger, err)
}

// CreateSubtask handles POST /api/v1/tasks/{id}/subtasks
func (h *TaskHandler) CreateSubtask(w http.ResponseWriter, r *http.Request) {
	taskID, userID, ok := h.taskIDs(w, r)
	if !ok {
		return
	}

	var req CreateSubtaskRequest
	if !readJSON(w, h.logger, r, &req) {
		return
	}

	subtaskID := uuid.New()
	err := h.cmds.CreateSubtask(r.Context(), taskID, userID, domain.CreateSubtask{
		SubtaskID: subtaskID,
		Title:     req.Title,
		Position:  req.Position,
	})
	if mapDomainError(w, h.logger, err) {
		return
	}

	writeJSON(w, h.logger, http.StatusCreated, map[string]string{"id": subtaskID.String()})
}

// CompleteSubtask handles POST /api/v1/tasks/{id}/subtasks/{sid}/complete
func (h *TaskHandler) CompleteSubtask(w http.ResponseWriter, r *http.Request) {
	taskID, userID, ok := h.taskIDs(w, r)
	if !ok {
		return
	}
	subtaskID, ok := parseUUID(w, h.logger, r, "sid")
	if !ok {
		return
	}
	err := h.cmds.CompleteSubtask(r.Context(), taskID, userID, domain.CompleteSubtask{
		SubtaskID:   subtaskID,
		CompletedAt: time.Now().UTC(),
	})
	writeCommandResult(w, h.logger, err)
}

// UncompleteSubtask handles POST /api/v1/tasks/{id}/subtasks/{sid}/uncomplete
func (h *TaskHandler) UncompleteSubtask(w http.ResponseWriter, r *http.Request) {
	taskID, userID, ok := h.taskIDs(w, r)
	if !ok {
		return
	}
	subtaskID, ok := parseUUID(w, h.logger, r, "sid")
	if !ok {
		return
	}
	err := h.cmds.UncompleteSubtask(r.Context(), taskID, userID, domain.UncompleteSubtask{
		SubtaskID: subtaskID,
	})
	writeCommandResult(w, h.logger, err)
}

// UpdateSubtaskTitle handles PATCH /api/v1/tasks/{id}/subtasks/{sid}
func (h *TaskHandler) UpdateSubtaskTitle(w http.ResponseWriter, r *http.Request) {
	taskID, userID, ok := h.taskIDs(w, r)
	if !ok {
		return
	}
	subtaskID, ok := parseUUID(w, h.logger, r, "sid")
	if !ok {
		return
	}

	var req UpdateSubtaskRequest
	if !readJSON(w, h.logger, r, &req) {
		return
	}

	err := h.cmds.UpdateSubtaskTitle(r.Context(), taskID, userID, domain.UpdateSubtaskTitle{
		SubtaskID: subtaskID,
		Title:     req.Title,
	})
	writeCommandResult(w, h.logger, err)
}

// AddLabel handles POST /api/v1/tasks/{id}/labels
func (h *TaskHandler) AddLabel(w http.ResponseWriter, r *http.Request) {
	taskID, userID, ok := h.taskIDs(w, r)
	if !ok {
		return
	}

	var req AddLabelRequest
	if !readJSON(w, h.logger, r, &req) {
		return
	}

	err := h.cmds.AddLabel(r.Context(), taskID, userID, domain.AddLabel{
		LabelID: req.LabelId,
	})
	writeCommandResult(w, h.logger, err)
}

// RemoveLabel handles DELETE /api/v1/tasks/{id}/labels/{lid}
func (h *TaskHandler) RemoveLabel(w http.ResponseWriter, r *http.Request) {
	taskID, userID, ok := h.taskIDs(w, r)
	if !ok {
		return
	}
	labelID, ok := parseUUID(w, h.logger, r, "lid")
	if !ok {
		return
	}

	err := h.cmds.RemoveLabel(r.Context(), taskID, userID, domain.RemoveLabel{
		LabelID: labelID,
	})
	writeCommandResult(w, h.logger, err)
}

// List handles GET /api/v1/tasks
func (h *TaskHandler) List(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, h.logger, r)
	if !ok {
		return
	}

	showDeleted := r.URL.Query().Get("is_deleted") == "true"
	query := `SELECT id, list_id, title, description, priority, due_date, due_time, position,
		is_completed, completed_at, is_deleted, created_at, updated_at, recurrence_rule
		FROM tasks WHERE user_id = $1`
	if showDeleted {
		query += " AND is_deleted = true"
	} else {
		query += " AND is_deleted = false"
	}
	args := []any{userID}
	argIdx := 2

	if listID := r.URL.Query().Get("list_id"); listID != "" {
		parsed, err := uuid.Parse(listID)
		if err != nil {
			writeError(w, h.logger, http.StatusBadRequest, "invalid list_id")
			return
		}
		query += fmt.Sprintf(" AND list_id = $%d", argIdx)
		args = append(args, parsed)
		argIdx++
	}

	if completed := r.URL.Query().Get("is_completed"); completed == "true" {
		query += fmt.Sprintf(" AND is_completed = $%d", argIdx)
		args = append(args, true)
		argIdx++
	} else if completed == "false" {
		query += fmt.Sprintf(" AND is_completed = $%d", argIdx)
		args = append(args, false)
		argIdx++
	}

	// Tasks with no list (inbox)
	if r.URL.Query().Get("inbox") == "true" {
		query += " AND list_id IS NULL"
	}

	if labelID := r.URL.Query().Get("label_id"); labelID != "" {
		parsed, err := uuid.Parse(labelID)
		if err != nil {
			writeError(w, h.logger, http.StatusBadRequest, "invalid label_id")
			return
		}
		query += fmt.Sprintf(" AND id IN (SELECT task_id FROM task_labels WHERE label_id = $%d)", argIdx)
		args = append(args, parsed)
		argIdx++
	}

	query += " ORDER BY position ASC"

	rows, err := h.pool.Query(r.Context(), query, args...)
	if err != nil {
		h.logger.Error().Err(err).Msg("querying tasks")
		writeError(w, h.logger, http.StatusInternalServerError, "internal error")
		return
	}
	defer rows.Close()

	tasks := make([]Task, 0)
	for rows.Next() {
		t, err := scanTaskRow(rows)
		if err != nil {
			h.logger.Error().Err(err).Msg("scanning task row")
			writeError(w, h.logger, http.StatusInternalServerError, "internal error")
			return
		}
		tasks = append(tasks, t)
	}
	if err := rows.Err(); err != nil {
		h.logger.Error().Err(err).Msg("iterating task rows")
		writeError(w, h.logger, http.StatusInternalServerError, "internal error")
		return
	}

	if err := h.loadLabelsForTasks(r.Context(), tasks); err != nil {
		h.logger.Error().Err(err).Msg("loading labels for tasks")
		writeError(w, h.logger, http.StatusInternalServerError, "internal error")
		return
	}
	if err := h.loadSubtasksForTasks(r.Context(), tasks); err != nil {
		h.logger.Error().Err(err).Msg("loading subtasks for tasks")
		writeError(w, h.logger, http.StatusInternalServerError, "internal error")
		return
	}

	writeJSON(w, h.logger, http.StatusOK, tasks)
}

// Get handles GET /api/v1/tasks/{id}
func (h *TaskHandler) Get(w http.ResponseWriter, r *http.Request) {
	taskID, userID, ok := h.taskIDs(w, r)
	if !ok {
		return
	}

	row := h.pool.QueryRow(r.Context(),
		`SELECT id, list_id, title, description, priority, due_date, due_time, position,
			is_completed, completed_at, is_deleted, created_at, updated_at, recurrence_rule
		 FROM tasks WHERE id = $1 AND user_id = $2`,
		taskID, userID,
	)

	t, err := scanTaskRow(row)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, h.logger, http.StatusNotFound, "task not found")
			return
		}
		h.logger.Error().Err(err).Msg("querying task")
		writeError(w, h.logger, http.StatusInternalServerError, "internal error")
		return
	}

	// Reuse batch loaders with a single-element slice
	tasks := []Task{t}
	if err := h.loadLabelsForTasks(r.Context(), tasks); err != nil {
		h.logger.Error().Err(err).Msg("loading labels for task")
		writeError(w, h.logger, http.StatusInternalServerError, "internal error")
		return
	}
	if err := h.loadSubtasksForTasks(r.Context(), tasks); err != nil {
		h.logger.Error().Err(err).Msg("loading subtasks for task")
		writeError(w, h.logger, http.StatusInternalServerError, "internal error")
		return
	}

	writeJSON(w, h.logger, http.StatusOK, tasks[0])
}

// scanTaskRow scans a task row from the standard SELECT columns into a Task.
func scanTaskRow(rows interface{ Scan(dest ...any) error }) (Task, error) {
	var t Task
	var listID *uuid.UUID
	var description, dueDate, dueTime, recurrenceRule sql.NullString
	var completedAt sql.NullTime

	err := rows.Scan(
		&t.Id, &listID, &t.Title, &description, &t.Priority, &dueDate, &dueTime,
		&t.Position, &t.IsCompleted, &completedAt, &t.IsDeleted,
		&t.CreatedAt, &t.UpdatedAt, &recurrenceRule,
	)
	if err != nil {
		return t, err
	}

	t.ListId = listID
	if description.Valid {
		t.Description = &description.String
	}
	if dueDate.Valid {
		t.DueDate = &dueDate.String
	}
	if dueTime.Valid {
		t.DueTime = &dueTime.String
	}
	if completedAt.Valid {
		t.CompletedAt = &completedAt.Time
	}
	if recurrenceRule.Valid && recurrenceRule.String != "" {
		t.RecurrenceRule = &recurrenceRule.String
	}
	return t, nil
}

// loadLabelsForTasks batch-loads labels for a slice of tasks.
func (h *TaskHandler) loadLabelsForTasks(ctx context.Context, tasks []Task) error {
	if len(tasks) == 0 {
		return nil
	}
	taskIDs := make([]uuid.UUID, len(tasks))
	for i, t := range tasks {
		taskIDs[i] = t.Id
	}

	rows, err := h.pool.Query(ctx,
		`SELECT tl.task_id, l.id, l.name, l.colour FROM labels l
		 JOIN task_labels tl ON tl.label_id = l.id
		 WHERE tl.task_id = ANY($1)`, taskIDs)
	if err != nil {
		return fmt.Errorf("batch loading labels: %w", err)
	}
	defer rows.Close()

	labelMap := make(map[uuid.UUID][]Label)
	for rows.Next() {
		var taskID uuid.UUID
		var l Label
		var colour sql.NullString
		if err := rows.Scan(&taskID, &l.Id, &l.Name, &colour); err != nil {
			return fmt.Errorf("scanning batch label: %w", err)
		}
		if colour.Valid {
			l.Colour = &colour.String
		}
		labelMap[taskID] = append(labelMap[taskID], l)
	}
	for i := range tasks {
		if labels, ok := labelMap[tasks[i].Id]; ok {
			tasks[i].Labels = &labels
		}
	}
	return nil
}

// loadSubtasksForTasks batch-loads subtasks for a slice of tasks.
func (h *TaskHandler) loadSubtasksForTasks(ctx context.Context, tasks []Task) error {
	if len(tasks) == 0 {
		return nil
	}
	taskIDs := make([]uuid.UUID, len(tasks))
	for i, t := range tasks {
		taskIDs[i] = t.Id
	}

	rows, err := h.pool.Query(ctx,
		`SELECT task_id, id, title, is_completed, position FROM subtasks
		 WHERE task_id = ANY($1) ORDER BY position ASC`, taskIDs)
	if err != nil {
		return fmt.Errorf("batch loading subtasks: %w", err)
	}
	defer rows.Close()

	subtaskMap := make(map[uuid.UUID][]Subtask)
	for rows.Next() {
		var taskID uuid.UUID
		var s Subtask
		if err := rows.Scan(&taskID, &s.Id, &s.Title, &s.IsCompleted, &s.Position); err != nil {
			return fmt.Errorf("scanning batch subtask: %w", err)
		}
		subtaskMap[taskID] = append(subtaskMap[taskID], s)
	}
	for i := range tasks {
		if subs, ok := subtaskMap[tasks[i].Id]; ok {
			tasks[i].Subtasks = &subs
		}
	}
	return nil
}
