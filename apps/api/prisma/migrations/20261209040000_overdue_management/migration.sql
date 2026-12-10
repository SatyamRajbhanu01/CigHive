BEGIN;

ALTER TABLE exchanges
ADD COLUMN IF NOT EXISTS overdue_since timestamptz,
ADD COLUMN IF NOT EXISTS overdue_minutes integer NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS escalation_level integer NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS last_reminder_at timestamptz;

UPDATE exchanges
SET overdue_since=due_at,
    overdue_minutes=GREATEST(
        0,
        FLOOR(
            EXTRACT(EPOCH FROM (now()-due_at))/60
        )::integer
    )
WHERE status='OVERDUE'
AND due_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS exchange_reminders (
    id text PRIMARY KEY,

    exchange_id text NOT NULL
        REFERENCES exchanges(id),

    recipient text NOT NULL
        REFERENCES "User"(id),

    reminder_type text NOT NULL,

    deadline_at timestamptz NOT NULL,

    escalation_level integer NOT NULL DEFAULT 0,

    created_at timestamptz NOT NULL DEFAULT now(),

    CHECK (
        reminder_type IN (
            'DUE_SOON',
            'OVERDUE',
            'OVERDUE_1H',
            'OVERDUE_6H',
            'OVERDUE_24H',
            'OVERDUE_48H'
        )
    ),

    CHECK (escalation_level BETWEEN 0 AND 4),

    UNIQUE (
        exchange_id,
        recipient,
        reminder_type,
        deadline_at
    )
);

CREATE INDEX IF NOT EXISTS exchange_reminders_history_idx
ON exchange_reminders(exchange_id,created_at);

CREATE INDEX IF NOT EXISTS exchange_overdue_tracking_idx
ON exchanges(status,due_at)
WHERE status IN (
    'BORROWED',
    'DUE_SOON',
    'OVERDUE'
);

CREATE INDEX IF NOT EXISTS extension_expiration_idx
ON exchange_extensions(proposed_due_at)
WHERE status='PENDING';

COMMIT;
