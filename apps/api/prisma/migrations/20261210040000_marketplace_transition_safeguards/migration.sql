BEGIN;

ALTER TABLE exchanges
ADD CONSTRAINT marketplace_exact_preparation_window
CHECK (
    marketplace_listing_id IS NULL
    OR preparation_due_at =
        created_at + interval '60 minutes'
);

ALTER TABLE exchanges
ADD CONSTRAINT marketplace_exact_receipt_window
CHECK (
    marketplace_listing_id IS NULL
    OR handover_prepared_at IS NULL
    OR receipt_due_at =
        handover_prepared_at + interval '24 hours'
);

ALTER TABLE exchanges
ADD CONSTRAINT marketplace_valid_purchase_status
CHECK (
    marketplace_listing_id IS NULL
    OR status IN (
        'ACCEPTED',
        'HANDOVER_PENDING',
        'COMPLETED',
        'CANCELLED'
    )
);

ALTER TABLE exchanges
ADD CONSTRAINT marketplace_completion_required
CHECK (
    marketplace_listing_id IS NULL
    OR status <> 'COMPLETED'
    OR (
        completed_at IS NOT NULL
        AND handover_at IS NOT NULL
        AND completed_at >= handover_prepared_at
        AND (
            receipt_overdue_at IS NULL
            OR completed_at >= receipt_overdue_at
        )
    )
);

ALTER TABLE exchanges
ADD CONSTRAINT marketplace_cancellation_required
CHECK (
    marketplace_listing_id IS NULL
    OR status <> 'CANCELLED'
    OR cancelled_at IS NOT NULL
);

CREATE UNIQUE INDEX marketplace_unique_receipt_escalation_idx
ON exchange_events(exchange_id)
WHERE event_type='MARKETPLACE_RECEIPT_OVERDUE';

CREATE FUNCTION enforce_marketplace_deadline_transitions()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN

    IF TG_OP='DELETE' THEN
        IF OLD.marketplace_listing_id IS NOT NULL THEN
            RAISE EXCEPTION
                'Marketplace purchase history cannot be deleted'
                USING ERRCODE='23514';
        END IF;

        RETURN OLD;
    END IF;

    IF NEW.marketplace_listing_id IS NULL THEN
        RETURN NEW;
    END IF;

    IF TG_OP='INSERT' THEN

        IF NEW.status IS DISTINCT FROM 'ACCEPTED'
           OR NEW.handover_prepared_at IS NOT NULL
           OR NEW.receipt_due_at IS NOT NULL
           OR NEW.receipt_overdue_at IS NOT NULL
           OR NEW.handover_at IS NOT NULL
           OR NEW.completed_at IS NOT NULL
           OR NEW.cancelled_at IS NOT NULL
        THEN
            RAISE EXCEPTION
                'Invalid initial marketplace deadline state'
                USING ERRCODE='23514';
        END IF;

        RETURN NEW;
    END IF;

    IF OLD.created_at IS DISTINCT FROM NEW.created_at
       OR OLD.preparation_due_at IS DISTINCT FROM
          NEW.preparation_due_at
    THEN
        RAISE EXCEPTION
            'Marketplace preparation deadline is immutable'
            USING ERRCODE='23514';
    END IF;

    IF OLD.handover_prepared_at IS DISTINCT FROM
       NEW.handover_prepared_at
       OR OLD.receipt_due_at IS DISTINCT FROM
          NEW.receipt_due_at
    THEN

        IF NOT (
            OLD.status='ACCEPTED'
            AND NEW.status='HANDOVER_PENDING'
            AND OLD.handover_prepared_at IS NULL
            AND OLD.receipt_due_at IS NULL
            AND NEW.handover_prepared_at IS NOT NULL
            AND NEW.receipt_due_at IS NOT NULL
        ) THEN
            RAISE EXCEPTION
                'Marketplace prepared timestamps are immutable'
                USING ERRCODE='23514';
        END IF;

    END IF;

    IF OLD.status='ACCEPTED'
       AND NEW.status='HANDOVER_PENDING'
    THEN

        IF NEW.handover_prepared_at IS NULL
           OR NEW.handover_prepared_at >=
              NEW.preparation_due_at
           OR clock_timestamp() >= NEW.preparation_due_at
           OR NEW.handover_prepared_at > clock_timestamp()
        THEN
            RAISE EXCEPTION
                'Marketplace preparation deadline exceeded'
                USING ERRCODE='23514';
        END IF;

        PERFORM 1
        FROM listings
        WHERE id=NEW.marketplace_listing_id
        AND owner=NEW.provider
        AND kind='SALE'
        AND status='RESERVED'
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION
                'Reserved marketplace inventory not found'
                USING ERRCODE='23514';
        END IF;

    END IF;

    IF OLD.receipt_overdue_at IS DISTINCT FROM
       NEW.receipt_overdue_at
    THEN

        IF OLD.receipt_overdue_at IS NOT NULL
           OR NEW.receipt_overdue_at IS NULL
           OR OLD.status IS DISTINCT FROM 'HANDOVER_PENDING'
           OR NEW.status IS DISTINCT FROM 'HANDOVER_PENDING'
           OR NEW.receipt_due_at IS NULL
           OR NEW.receipt_overdue_at < NEW.receipt_due_at
           OR NEW.receipt_overdue_at > clock_timestamp()
        THEN
            RAISE EXCEPTION
                'Invalid marketplace overdue marker transition'
                USING ERRCODE='23514';
        END IF;

    END IF;

    IF OLD.completed_at IS NOT NULL
       AND OLD.completed_at IS DISTINCT FROM NEW.completed_at
    THEN
        RAISE EXCEPTION
            'Marketplace completion timestamp is immutable'
            USING ERRCODE='23514';
    END IF;

    IF OLD.cancelled_at IS NOT NULL
       AND OLD.cancelled_at IS DISTINCT FROM NEW.cancelled_at
    THEN
        RAISE EXCEPTION
            'Marketplace cancellation timestamp is immutable'
            USING ERRCODE='23514';
    END IF;

    IF OLD.handover_at IS NOT NULL
       AND OLD.handover_at IS DISTINCT FROM NEW.handover_at
    THEN
        RAISE EXCEPTION
            'Marketplace handover timestamp is immutable'
            USING ERRCODE='23514';
    END IF;

    IF NEW.status IN ('ACCEPTED','HANDOVER_PENDING')
       AND (
           NEW.completed_at IS NOT NULL
           OR NEW.cancelled_at IS NOT NULL
           OR NEW.handover_at IS NOT NULL
       )
    THEN
        RAISE EXCEPTION
            'Invalid active marketplace lifecycle timestamps'
            USING ERRCODE='23514';
    END IF;

    RETURN NEW;

END;
$function$;

CREATE TRIGGER marketplace_deadline_transition_guard
BEFORE INSERT OR UPDATE OR DELETE
ON exchanges
FOR EACH ROW
EXECUTE FUNCTION enforce_marketplace_deadline_transitions();

COMMIT;
