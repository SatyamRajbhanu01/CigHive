BEGIN;

ALTER TABLE exchanges
ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now(),
ADD COLUMN IF NOT EXISTS handover_at timestamptz,
ADD COLUMN IF NOT EXISTS completed_at timestamptz,
ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
ADD COLUMN IF NOT EXISTS cancellation_reason text,
ADD COLUMN IF NOT EXISTS original_due_at timestamptz;

UPDATE exchanges
SET original_due_at=due_at
WHERE original_due_at IS NULL
AND due_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS exchange_extensions (
    id text PRIMARY KEY,
    exchange_id text NOT NULL REFERENCES exchanges(id),
    requested_by text NOT NULL REFERENCES "User"(id),
    additional_hours integer NOT NULL,
    reason text NOT NULL,
    previous_due_at timestamptz NOT NULL,
    proposed_due_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'PENDING',
    decided_by text REFERENCES "User"(id),
    decision_note text,
    decided_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CHECK (additional_hours BETWEEN 1 AND 168),
    CHECK (proposed_due_at > previous_due_at),
    CHECK (
        status IN (
            'PENDING',
            'APPROVED',
            'REJECTED',
            'CANCELLED',
            'EXPIRED'
        )
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS
one_pending_extension_per_exchange
ON exchange_extensions(exchange_id)
WHERE status='PENDING';

CREATE TABLE IF NOT EXISTS exchange_disputes (
    id text PRIMARY KEY,
    exchange_id text NOT NULL REFERENCES exchanges(id),
    raised_by text NOT NULL REFERENCES "User"(id),
    category text NOT NULL,
    description text NOT NULL,
    status text NOT NULL DEFAULT 'OPEN',
    resolution text,
    resolved_by text REFERENCES "User"(id),
    resolved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CHECK (
        category IN (
            'DAMAGED_ITEM',
            'NOT_RETURNED',
            'HANDOVER_ISSUE',
            'PAYMENT_ISSUE',
            'ITEM_MISMATCH',
            'OTHER'
        )
    ),

    CHECK (
        status IN (
            'OPEN',
            'UNDER_REVIEW',
            'RESOLVED',
            'DISMISSED'
        )
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS
one_active_dispute_per_exchange
ON exchange_disputes(exchange_id)
WHERE status IN ('OPEN','UNDER_REVIEW');

CREATE TABLE IF NOT EXISTS exchange_events (
    id text PRIMARY KEY,
    exchange_id text NOT NULL REFERENCES exchanges(id),
    actor_id text REFERENCES "User"(id),
    event_type text NOT NULL,
    previous_status text,
    new_status text,
    details jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS exchange_events_timeline_idx
ON exchange_events(exchange_id,created_at);

CREATE INDEX IF NOT EXISTS exchange_extensions_status_idx
ON exchange_extensions(exchange_id,status);

CREATE INDEX IF NOT EXISTS exchange_disputes_status_idx
ON exchange_disputes(status,created_at);

COMMIT;
