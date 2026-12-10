BEGIN;

ALTER TABLE requests
ADD COLUMN origin TEXT NOT NULL DEFAULT 'COMMUNITY'
CHECK (
    origin IN ('COMMUNITY','MARKETPLACE')
);

ALTER TABLE requests
ADD CONSTRAINT marketplace_request_buy_only
CHECK (
    origin <> 'MARKETPLACE'
    OR intent = 'BUY'
);

CREATE INDEX requests_origin_scope_idx
ON requests(community,origin,status);

CREATE FUNCTION synchronize_marketplace_inventory()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    affected INTEGER;
BEGIN
    IF TG_OP = 'UPDATE' THEN

        IF OLD.marketplace_listing_id
           IS DISTINCT FROM NEW.marketplace_listing_id
        THEN
            RAISE EXCEPTION
                'Marketplace listing association is immutable';
        END IF;

        IF NEW.marketplace_listing_id IS NULL THEN
            RETURN NEW;
        END IF;

        IF OLD.request_id IS DISTINCT FROM NEW.request_id
           OR OLD.borrower IS DISTINCT FROM NEW.borrower
           OR OLD.provider IS DISTINCT FROM NEW.provider
           OR OLD.intent IS DISTINCT FROM NEW.intent
           OR OLD.price IS DISTINCT FROM NEW.price
        THEN
            RAISE EXCEPTION
                'Marketplace purchase identity is immutable';
        END IF;

        IF OLD.status = NEW.status THEN
            RETURN NEW;
        END IF;

        IF NOT (
            (OLD.status = 'ACCEPTED'
             AND NEW.status IN (
                 'HANDOVER_PENDING','CANCELLED'
             ))
            OR
            (OLD.status = 'HANDOVER_PENDING'
             AND NEW.status IN (
                 'COMPLETED','CANCELLED'
             ))
        ) THEN
            RAISE EXCEPTION
                'Invalid marketplace purchase transition';
        END IF;

        IF NEW.status = 'COMPLETED' THEN

            UPDATE listings
            SET status = 'SOLD',
                sold_at = now(),
                updated_at = now(),
                revision = revision + 1
            WHERE id = NEW.marketplace_listing_id
              AND owner = NEW.provider
              AND kind = 'SALE'
              AND status = 'RESERVED';

            GET DIAGNOSTICS affected = ROW_COUNT;

            IF affected <> 1 THEN
                RAISE EXCEPTION
                    'Reserved marketplace inventory not found';
            END IF;

        ELSIF NEW.status = 'CANCELLED' THEN

            UPDATE listings
            SET status = CASE
                    WHEN expires_at IS NOT NULL
                         AND expires_at <= clock_timestamp()
                    THEN 'EXPIRED'
                    ELSE 'OPEN'
                END,
                expired_at = CASE
                    WHEN expires_at IS NOT NULL
                         AND expires_at <= clock_timestamp()
                    THEN now()
                    ELSE NULL
                END,
                updated_at = now(),
                revision = revision + 1
            WHERE id = NEW.marketplace_listing_id
              AND owner = NEW.provider
              AND kind = 'SALE'
              AND status = 'RESERVED';

            GET DIAGNOSTICS affected = ROW_COUNT;

            IF affected <> 1 THEN
                RAISE EXCEPTION
                    'Marketplace inventory release failed';
            END IF;

        END IF;

        RETURN NEW;
    END IF;

    IF NEW.marketplace_listing_id IS NULL THEN
        RETURN NEW;
    END IF;

    IF NEW.intent <> 'BUY'
       OR NEW.status <> 'ACCEPTED'
       OR NEW.borrower = NEW.provider
    THEN
        RAISE EXCEPTION
            'Invalid marketplace purchase';
    END IF;

    UPDATE listings l
    SET status = 'RESERVED',
        updated_at = now(),
        revision = revision + 1
    FROM requests r
    WHERE l.id = NEW.marketplace_listing_id
      AND l.kind = 'SALE'
      AND l.status = 'OPEN'
      AND l.owner = NEW.provider
      AND (
          l.expires_at IS NULL
          OR l.expires_at > clock_timestamp()
      )
      AND r.id = NEW.request_id
      AND r.origin = 'MARKETPLACE'
      AND r.intent = 'BUY'
      AND r.status = 'MATCHED'
      AND r.owner = NEW.borrower
      AND r.community = l.community
      AND r.budget = NEW.price
      AND EXISTS (
          SELECT 1 FROM "User" u
          WHERE u.id = NEW.borrower
            AND u."communityId" = l.community
      )
      AND EXISTS (
          SELECT 1 FROM "User" u
          WHERE u.id = NEW.provider
            AND u."communityId" = l.community
      );

    GET DIAGNOSTICS affected = ROW_COUNT;

    IF affected <> 1 THEN
        RAISE EXCEPTION
            'Marketplace inventory reservation failed';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER marketplace_inventory_sync
AFTER INSERT OR UPDATE
ON exchanges
FOR EACH ROW
EXECUTE FUNCTION synchronize_marketplace_inventory();

COMMIT;
