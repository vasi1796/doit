package projection

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/vasi1796/doit/internal/eventstore"
)

// Read the projected row in the same transaction. The column lists are the
// public snapshot contract, independent of future read-model columns.
func saveSnapshot(ctx context.Context, tx pgx.Tx, e eventstore.Event) error {
	if e.EventType == eventstore.EventListDeleted || e.EventType == eventstore.EventLabelDeleted {
		if e.EventType == eventstore.EventListDeleted {
			if _, err := tx.Exec(ctx, `UPDATE aggregate_snapshots SET data=jsonb_set(data,'{list_id}','null'), updated_at=now()
 WHERE aggregate_type='task' AND user_id=$1 AND data->>'list_id'=$2`, e.UserID, e.AggregateID.String()); err != nil {
				return fmt.Errorf("moving snapshot tasks to inbox: %w", err)
			}
		}
		_, err := tx.Exec(ctx, `DELETE FROM aggregate_snapshots WHERE aggregate_id=$1 AND aggregate_type=$2 AND user_id=$3`, e.AggregateID, e.AggregateType, e.UserID)
		return err
	}
	const insert = `INSERT INTO aggregate_snapshots (aggregate_id,aggregate_type,user_id,version,data)
 SELECT $1,$2,$3,$4,to_jsonb(t) FROM (`
	const upsert = ` WHERE id=$1 AND user_id=$3) t
 ON CONFLICT (aggregate_id,aggregate_type) DO UPDATE
 SET version=EXCLUDED.version,data=EXCLUDED.data,updated_at=now()
 WHERE aggregate_snapshots.user_id=EXCLUDED.user_id AND aggregate_snapshots.version<=EXCLUDED.version`
	var query string
	switch e.AggregateType {
	case eventstore.AggregateTypeTask:
		query = insert + `SELECT id,list_id,title,description,priority,due_date,due_time,position,
 is_completed,completed_at,is_deleted,created_at,updated_at,recurrence_rule FROM tasks` + upsert
	case eventstore.AggregateTypeList:
		query = insert + `SELECT id,name,colour,icon,position,created_at,updated_at FROM lists` + upsert
	case eventstore.AggregateTypeLabel:
		query = insert + `SELECT id,name,colour,position,created_at,updated_at FROM labels` + upsert
	default:
		return nil
	}
	_, err := tx.Exec(ctx, query, e.AggregateID, e.AggregateType, e.UserID, e.Version)
	return err
}
