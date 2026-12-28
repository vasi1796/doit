package eventstore

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rs/zerolog"
)

const pgUniqueViolation = "23505"

const insertSQL = `INSERT INTO events (id, aggregate_id, aggregate_type, event_type, user_id, data, timestamp, counter, version)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`

const insertOutboxSQL = `INSERT INTO outbox (event_id, aggregate_id, aggregate_type, event_type, user_id, data, timestamp, counter, version)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`

const claimOutboxSQL = `SELECT id, event_id, aggregate_id, aggregate_type, event_type, user_id, data, timestamp, counter, version, created_at
FROM outbox WHERE published = false ORDER BY created_at ASC LIMIT $1 FOR UPDATE SKIP LOCKED`

const markPublishedSQL = `UPDATE outbox SET published = true WHERE id = ANY($1)`

const deletePublishedOutboxSQL = `DELETE FROM outbox WHERE published = true AND created_at < NOW() - INTERVAL '7 days'`

const loadByAggregateSQL = `SELECT id, aggregate_id, aggregate_type, event_type, user_id, data, timestamp, counter, version
FROM events WHERE aggregate_id = $1 ORDER BY version ASC`

const loadByAggregateFromVersionSQL = `SELECT id, aggregate_id, aggregate_type, event_type, user_id, data, timestamp, counter, version
FROM events WHERE aggregate_id = $1 AND version >= $2 ORDER BY version ASC`

const userEventsSQL = `SELECT id, aggregate_id, aggregate_type, event_type, user_id, data, timestamp, counter, version
FROM events WHERE user_id = $1 AND (timestamp, counter) > ($2, $3)`

const eventOrder = ` ORDER BY timestamp, counter, version, id`
const loadByUserSinceSQL = userEventsSQL + eventOrder

// Store provides append and query operations on the event store.
type Store struct {
	pool   *pgxpool.Pool
	logger zerolog.Logger
}

// Pool exposes the connection pool for transaction management by callers.
func (s *Store) Pool() *pgxpool.Pool { return s.pool }

func New(pool *pgxpool.Pool, logger zerolog.Logger) *Store {
	return &Store{pool: pool, logger: logger}
}

func validateSameAggregate(events []Event) error {
	if len(events) == 0 {
		return ErrNoEvents
	}
	aggregateID := events[0].AggregateID
	for _, e := range events[1:] {
		if e.AggregateID != aggregateID || e.UserID != events[0].UserID {
			return fmt.Errorf("eventstore: all events must belong to the same aggregate and user")
		}
	}
	return nil
}

// SyncPosition returns the inclusive end of a delivered batch at the
// millisecond precision of the wire cursor. For legacy microsecond events
// resume just before counter zero of the next millisecond.
func SyncPosition(timestamp time.Time, counter int) (time.Time, int) {
	if !timestamp.Equal(timestamp.Truncate(time.Millisecond)) {
		return timestamp.Truncate(time.Millisecond).Add(time.Millisecond), -1
	}
	return timestamp, counter
}

func lockUserStream(ctx context.Context, tx pgx.Tx, userID uuid.UUID) error {
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, userID.String()); err != nil {
		return fmt.Errorf("locking user event stream: %w", err)
	}
	return nil
}

// ActiveReferencesTx checks the event log because list and label projections
// can lag behind a completion. Hold the same per-user lock as AppendTx so
// deletion cannot slip between the lookup and the new task's append.
func ActiveReferencesTx(ctx context.Context, tx pgx.Tx, userID uuid.UUID, ids []uuid.UUID) (map[uuid.UUID]AggregateType, error) {
	if err := lockUserStream(ctx, tx, userID); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `SELECT created.aggregate_id, created.aggregate_type
 FROM events created
 WHERE created.user_id=$1 AND created.aggregate_id=ANY($2)
 AND created.event_type IN ('ListCreated','LabelCreated')
 AND NOT EXISTS (SELECT 1 FROM events deleted
 WHERE deleted.aggregate_id=created.aggregate_id AND deleted.user_id=$1
 AND deleted.event_type IN ('ListDeleted','LabelDeleted'))`, userID, ids)
	if err != nil {
		return nil, fmt.Errorf("querying active references: %w", err)
	}
	defer rows.Close()
	active := make(map[uuid.UUID]AggregateType)
	for rows.Next() {
		var id uuid.UUID
		var kind AggregateType
		if err := rows.Scan(&id, &kind); err != nil {
			return nil, fmt.Errorf("scanning task reference: %w", err)
		}
		active[id] = kind
	}
	return active, rows.Err()
}

// orderForSync gives the API and recurring worker a shared per-user HLC.
// Both can timestamp a command before another writer commits. Serialise just
// the append, then read the last committed HLC in a fresh READ COMMITTED
// statement. A pull can now safely resume after its last visible event.
func orderForSync(ctx context.Context, tx pgx.Tx, events []Event) error {
	userID := events[0].UserID
	if err := lockUserStream(ctx, tx, userID); err != nil {
		return err
	}
	var last time.Time
	var counter int
	err := tx.QueryRow(ctx, `SELECT timestamp, counter FROM events
		WHERE user_id = $1 ORDER BY timestamp DESC, counter DESC LIMIT 1`, userID).Scan(&last, &counter)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("reading last event clock: %w", err)
	}

	last, counter = SyncPosition(last, counter)
	for i := range events {
		e := &events[i]
		e.Timestamp = e.Timestamp.Truncate(time.Millisecond)
		if e.Timestamp.Before(last) || (e.Timestamp.Equal(last) && e.Counter <= counter) {
			e.Timestamp, e.Counter = last, counter+1
		}
		last, counter = e.Timestamp, e.Counter
	}
	return nil
}

// AppendTx inserts events into an existing transaction.
// Used by the transactional outbox pattern where events and outbox rows
// must be committed atomically. Updates the slice in place so the outbox
// carries exactly the HLCs stored in the event log.
func (s *Store) AppendTx(ctx context.Context, tx pgx.Tx, events []Event) error {
	if err := validateSameAggregate(events); err != nil {
		return err
	}
	if err := orderForSync(ctx, tx, events); err != nil {
		return err
	}
	for _, e := range events {
		_, err := tx.Exec(ctx, insertSQL,
			e.ID, e.AggregateID, e.AggregateType, e.EventType,
			e.UserID, e.Data, e.Timestamp, e.Counter, e.Version,
		)
		if err != nil {
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == pgUniqueViolation {
				return ErrVersionConflict
			}
			return fmt.Errorf("inserting event: %w", err)
		}
	}
	return nil
}

// InsertOutbox writes outbox rows into an existing transaction.
func (s *Store) InsertOutbox(ctx context.Context, tx pgx.Tx, events []Event) error {
	for _, e := range events {
		_, err := tx.Exec(ctx, insertOutboxSQL,
			e.ID, e.AggregateID, e.AggregateType, e.EventType, e.UserID, e.Data,
			e.Timestamp, e.Counter, e.Version,
		)
		if err != nil {
			return fmt.Errorf("inserting outbox entry: %w", err)
		}
	}
	return nil
}

// Append writes events atomically in a self-managed transaction.
// WARNING: This does NOT write outbox rows — events appended here will never
// be published to RabbitMQ. Use AppendTx + InsertOutbox (via CommandHandler)
// for production writes. This method exists only for test setup.
func (s *Store) Append(ctx context.Context, events []Event) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("beginning transaction: %w", err)
	}
	defer func() {
		if rbErr := tx.Rollback(ctx); rbErr != nil && !errors.Is(rbErr, pgx.ErrTxClosed) {
			s.logger.Error().Err(rbErr).Msg("eventstore: rollback failed")
		}
	}()

	if err := s.AppendTx(ctx, tx, events); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ClaimOutbox selects unpublished outbox entries with row-level locking.
// Concurrent pollers skip locked rows via FOR UPDATE SKIP LOCKED.
func (s *Store) ClaimOutbox(ctx context.Context, tx pgx.Tx, batchSize int) ([]OutboxEntry, error) {
	rows, err := tx.Query(ctx, claimOutboxSQL, batchSize)
	if err != nil {
		return nil, fmt.Errorf("claiming outbox entries: %w", err)
	}
	defer rows.Close()

	var entries []OutboxEntry
	for rows.Next() {
		var e OutboxEntry
		if err := rows.Scan(&e.ID, &e.EventID, &e.AggregateID, &e.AggregateType,
			&e.EventType, &e.UserID, &e.Data, &e.Timestamp, &e.Counter, &e.Version, &e.CreatedAt); err != nil {
			return nil, fmt.Errorf("scanning outbox entry: %w", err)
		}
		entries = append(entries, e)
	}
	return entries, rows.Err()
}

// MarkPublished updates outbox entries as published within the given transaction.
func (s *Store) MarkPublished(ctx context.Context, tx pgx.Tx, ids []int64) error {
	_, err := tx.Exec(ctx, markPublishedSQL, ids)
	return err
}

// CleanupOutbox deletes published outbox entries older than 7 days.
func (s *Store) CleanupOutbox(ctx context.Context) (int64, error) {
	tag, err := s.pool.Exec(ctx, deletePublishedOutboxSQL)
	if err != nil {
		return 0, fmt.Errorf("cleaning up outbox: %w", err)
	}
	return tag.RowsAffected(), nil
}

// LoadByAggregate returns all events for the given aggregate, ordered by version.
func (s *Store) LoadByAggregate(ctx context.Context, aggregateID uuid.UUID) ([]Event, error) {
	rows, err := s.pool.Query(ctx, loadByAggregateSQL, aggregateID)
	if err != nil {
		return nil, fmt.Errorf("querying events by aggregate: %w", err)
	}
	defer rows.Close()
	return scanEvents(rows)
}

// LoadByAggregateFromVersion returns events starting from the specified version.
func (s *Store) LoadByAggregateFromVersion(ctx context.Context, aggregateID uuid.UUID, fromVersion int) ([]Event, error) {
	rows, err := s.pool.Query(ctx, loadByAggregateFromVersionSQL, aggregateID, fromVersion)
	if err != nil {
		return nil, fmt.Errorf("querying events by aggregate from version: %w", err)
	}
	defer rows.Close()
	return scanEvents(rows)
}

// LoadByUserSince returns all events for a user since the given HLC timestamp.
func (s *Store) LoadByUserSince(ctx context.Context, userID uuid.UUID, since time.Time, sinceCounter int) ([]Event, error) {
	rows, err := s.pool.Query(ctx, loadByUserSinceSQL, userID, since, sinceCounter)
	if err != nil {
		return nil, fmt.Errorf("querying events by user since: %w", err)
	}
	defer rows.Close()
	return scanEvents(rows)
}

// LoadUserPage fetches one lookahead row. Never split a group sharing a
// wire cursor, including legacy microsecond timestamps in the same millisecond.
func (s *Store) LoadUserPage(ctx context.Context, userID uuid.UUID, since time.Time, counter, limit int) ([]Event, bool, error) {
	if limit <= 0 {
		events, err := s.LoadByUserSince(ctx, userID, since, counter)
		return events, false, err
	}
	rows, err := s.pool.Query(ctx, loadByUserSinceSQL+` LIMIT $4`, userID, since, counter, limit+1)
	if err != nil {
		return nil, false, fmt.Errorf("querying user page: %w", err)
	}
	events, err := scanEvents(rows)
	rows.Close()
	if err != nil || len(events) <= limit {
		return events, false, err
	}
	end, n := SyncPosition(events[limit].Timestamp, events[limit].Counter)
	for limit > 0 {
		last := events[limit-1]
		stamp, c := SyncPosition(last.Timestamp, last.Counter)
		if !stamp.Equal(end) || c != n {
			break
		}
		limit--
	}
	if limit > 0 {
		return events[:limit], true, nil
	}
	// An unusually large legacy tie can exceed the requested page size.
	rows, err = s.pool.Query(ctx, userEventsSQL+` AND (timestamp,counter)<=($4,$5)`+eventOrder, userID, since, counter, end, n)
	if err != nil {
		return nil, false, fmt.Errorf("querying tied events: %w", err)
	}
	defer rows.Close()
	events, err = scanEvents(rows)
	if err != nil {
		return nil, false, err
	}
	var more bool
	err = s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM events WHERE user_id=$1 AND (timestamp,counter)>($2,$3))`, userID, end, n).Scan(&more)
	if err != nil {
		return nil, false, fmt.Errorf("checking next page: %w", err)
	}
	return events, more, nil
}

const loadAllBatchedSQL = `SELECT id, aggregate_id, aggregate_type, event_type, user_id, data, timestamp, counter, version
FROM events ORDER BY timestamp ASC, counter ASC, version ASC LIMIT $1 OFFSET $2`

const countEventsSQL = `SELECT COUNT(*) FROM events`

// LoadAllBatched streams all events through a callback in batches of the given size.
// Events are ordered by (timestamp, counter, version) for correct replay ordering.
// Returns the total number of events processed.
func (s *Store) LoadAllBatched(ctx context.Context, batchSize int, fn func([]Event) error) (int, error) {
	total := 0
	offset := 0
	for {
		rows, err := s.pool.Query(ctx, loadAllBatchedSQL, batchSize, offset)
		if err != nil {
			return total, fmt.Errorf("querying all events at offset %d: %w", offset, err)
		}
		batch, err := scanEvents(rows)
		if err != nil {
			return total, err
		}
		if len(batch) == 0 {
			break
		}
		if err := fn(batch); err != nil {
			return total, fmt.Errorf("processing batch at offset %d: %w", offset, err)
		}
		total += len(batch)
		offset += len(batch)
	}
	return total, nil
}

// CountEvents returns the total number of events in the store.
func (s *Store) CountEvents(ctx context.Context) (int, error) {
	var count int
	err := s.pool.QueryRow(ctx, countEventsSQL).Scan(&count)
	return count, err
}

func scanEvents(rows pgx.Rows) ([]Event, error) {
	events := make([]Event, 0)
	for rows.Next() {
		var e Event
		err := rows.Scan(
			&e.ID, &e.AggregateID, &e.AggregateType, &e.EventType,
			&e.UserID, &e.Data, &e.Timestamp, &e.Counter, &e.Version,
		)
		if err != nil {
			return nil, fmt.Errorf("scanning event row: %w", err)
		}
		events = append(events, e)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterating event rows: %w", err)
	}
	return events, nil
}
