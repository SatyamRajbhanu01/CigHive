BEGIN;

ALTER TABLE exchanges
ADD COLUMN preparation_due_at TIMESTAMPTZ,
ADD COLUMN handover_prepared_at TIMESTAMPTZ,
ADD COLUMN receipt_due_at TIMESTAMPTZ,
ADD COLUMN receipt_overdue_at TIMESTAMPTZ;

UPDATE exchanges
SET preparation_due_at =
    created_at + interval '60 minutes'
WHERE marketplace_listing_id IS NOT NULL;

WITH prepared AS (
    SELECT
        exchange_id,
        min(created_at) AS prepared_at
    FROM exchange_events
    WHERE new_status='HANDOVER_PENDING'
    GROUP BY exchange_id
)
UPDATE exchanges e
SET handover_prepared_at=p.prepared_at,
    receipt_due_at=
        p.prepared_at + interval '24 hours'
FROM prepared p
WHERE e.id=p.exchange_id
AND e.marketplace_listing_id IS NOT NULL;

CREATE INDEX marketplace_preparation_deadline_idx
ON exchanges(preparation_due_at,id)
WHERE marketplace_listing_id IS NOT NULL
AND status='ACCEPTED';

CREATE INDEX marketplace_receipt_deadline_idx
ON exchanges(receipt_due_at,id)
WHERE marketplace_listing_id IS NOT NULL
AND status='HANDOVER_PENDING'
AND receipt_overdue_at IS NULL;

ALTER TABLE exchanges
ADD CONSTRAINT marketplace_deadline_scope
CHECK (
    marketplace_listing_id IS NOT NULL
    OR (
        preparation_due_at IS NULL
        AND handover_prepared_at IS NULL
        AND receipt_due_at IS NULL
        AND receipt_overdue_at IS NULL
    )
);

ALTER TABLE exchanges
ADD CONSTRAINT marketplace_receipt_deadline_order
CHECK (
    (
        handover_prepared_at IS NULL
        AND receipt_due_at IS NULL
    )
    OR (
        handover_prepared_at IS NOT NULL
        AND receipt_due_at IS NOT NULL
        AND receipt_due_at > handover_prepared_at
    )
);

ALTER TABLE exchanges
ADD CONSTRAINT marketplace_receipt_overdue_order
CHECK (
    receipt_overdue_at IS NULL
    OR (
        receipt_due_at IS NOT NULL
        AND receipt_overdue_at >= receipt_due_at
    )
);


ALTER TABLE exchanges
ADD CONSTRAINT marketplace_preparation_required
CHECK (
    marketplace_listing_id IS NULL
    OR preparation_due_at IS NOT NULL
);

ALTER TABLE exchanges
ADD CONSTRAINT marketplace_preparation_deadline_order
CHECK (
    preparation_due_at IS NULL
    OR preparation_due_at > created_at
);

ALTER TABLE exchanges
ADD CONSTRAINT marketplace_prepared_state_required
CHECK (
    marketplace_listing_id IS NULL
    OR status NOT IN (
        'HANDOVER_PENDING',
        'COMPLETED'
    )
    OR (
        handover_prepared_at IS NOT NULL
        AND receipt_due_at IS NOT NULL
    )
);

ALTER TABLE exchanges
ADD CONSTRAINT marketplace_accepted_not_prepared
CHECK (
    marketplace_listing_id IS NULL
    OR status<>'ACCEPTED'
    OR (
        handover_prepared_at IS NULL
        AND receipt_due_at IS NULL
        AND receipt_overdue_at IS NULL
    )
);

ALTER TABLE exchanges
ADD CONSTRAINT marketplace_preparation_timestamp_order
CHECK (
    handover_prepared_at IS NULL
    OR handover_prepared_at>=created_at
);

COMMIT;
