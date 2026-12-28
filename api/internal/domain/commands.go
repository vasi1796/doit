package domain

import (
	"time"

	"github.com/google/uuid"
)

// Task commands

type CreateTask struct {
	TaskID         uuid.UUID
	UserID         uuid.UUID
	Title          string
	Description    string
	Priority       Priority
	DueDate        *time.Time
	DueTime        *string
	ListID         *uuid.UUID
	Position       string
	RecurrenceRule RecurrenceRule
	Labels         []uuid.UUID
}

type CompleteTask struct {
	CompletedAt time.Time
}

type UncompleteTask struct{}

type DeleteTask struct {
	DeletedAt time.Time
}

type RestoreTask struct{}

type MoveTask struct {
	ListID   *uuid.UUID
	Position string
}

type ReorderTask struct {
	Position string
}

type UpdateTaskDescription struct {
	Description string
}

type UpdateTaskTitle struct {
	Title string
}

type UpdateTaskPriority struct {
	Priority Priority
}

type UpdateTaskDueDate struct {
	DueDate *time.Time
}

type AddLabel struct {
	LabelID uuid.UUID
}

type RemoveLabel struct {
	LabelID uuid.UUID
}

type CreateSubtask struct {
	SubtaskID uuid.UUID
	Title     string
	Position  string
}

type CompleteSubtask struct {
	SubtaskID   uuid.UUID
	CompletedAt time.Time
}

type UpdateSubtaskTitle struct {
	SubtaskID uuid.UUID
	Title     string
}

type UncompleteSubtask struct {
	SubtaskID uuid.UUID
}

type UpdateTaskRecurrence struct {
	RecurrenceRule RecurrenceRule
}

type UpdateTaskDueTime struct {
	DueTime *string
}

// List commands

type CreateList struct {
	ListID   uuid.UUID
	UserID   uuid.UUID
	Name     string
	Colour   string
	Icon     string
	Position string
}

type DeleteList struct {
	DeletedAt time.Time
}

type UpdateListName struct {
	Name string
}

type UpdateListColour struct {
	Colour string
}

type ReorderList struct {
	Position string
}

// UpdateList carries the changed fields of a list edit; nil means unchanged.
// Handled as a single atomic command so one sync op never splits into
// partially-applied field commands across retries.
type UpdateList struct {
	Name     *string
	Colour   *string
	Position *string
}

// Label commands

type CreateLabel struct {
	LabelID  uuid.UUID
	UserID   uuid.UUID
	Name     string
	Colour   string
	Position string
}

type DeleteLabel struct {
	DeletedAt time.Time
}

type UpdateLabelName struct {
	Name string
}

type UpdateLabelColour struct {
	Colour string
}

type ReorderLabel struct {
	Position string
}

// UpdateLabel carries the changed fields of a label edit; nil means unchanged.
type UpdateLabel struct {
	Name     *string
	Colour   *string
	Position *string
}

// UpdateTask groups the provided fields. A nil command leaves a field untouched,
// while a present command with a nil value explicitly clears it.
type UpdateTask struct {
	Title       *UpdateTaskTitle
	Description *UpdateTaskDescription
	Priority    *UpdateTaskPriority
	DueDate     *UpdateTaskDueDate
	DueTime     *UpdateTaskDueTime
	Recurrence  *UpdateTaskRecurrence
	Move        *MoveTask
	Reorder     *ReorderTask
}
