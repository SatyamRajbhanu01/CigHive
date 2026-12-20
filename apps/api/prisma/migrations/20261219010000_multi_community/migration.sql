BEGIN;
-- The original communityId remains a preferred/default workspace, not a
-- membership authorization check. New accounts use a reserved onboarding ID.
INSERT INTO communities(id,organization_id,name)
VALUES('__onboarding__','local','Community setup');
CREATE TABLE community_memberships (
    community_id TEXT NOT NULL REFERENCES communities(id),
    member_id TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('OWNER','ADMIN','MEMBER')),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(community_id,member_id),
    CHECK(community_id<>'__onboarding__')
);
CREATE INDEX community_memberships_member_idx ON community_memberships(member_id,community_id);
INSERT INTO community_memberships(community_id,member_id,role)
SELECT "communityId",id,CASE WHEN role='ADMIN' THEN 'ADMIN' ELSE 'MEMBER' END FROM "User";
CREATE TABLE community_invites (
    id TEXT PRIMARY KEY,
    community_id TEXT NOT NULL REFERENCES communities(id),
    created_by TEXT NOT NULL REFERENCES "User"(id),
    code_hash TEXT UNIQUE NOT NULL CHECK(length(code_hash)=64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    uses INTEGER NOT NULL DEFAULT 0 CHECK(uses>=0),
    CHECK(expires_at>created_at),
    CHECK(community_id<>'__onboarding__')
);
CREATE INDEX community_invites_scope_idx ON community_invites(community_id,created_at DESC);

CREATE OR REPLACE FUNCTION public.synchronize_marketplace_inventory()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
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
                sold_at = NEW.completed_at,
                updated_at = NEW.completed_at,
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
                         AND expires_at <= NEW.cancelled_at
                    THEN 'EXPIRED'
                    ELSE 'OPEN'
                END,
                expired_at = CASE
                    WHEN expires_at IS NOT NULL
                         AND expires_at <= NEW.cancelled_at
                    THEN NEW.cancelled_at
                    ELSE NULL
                END,
                updated_at = NEW.cancelled_at,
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
        updated_at = statement_timestamp(),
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
          SELECT 1 FROM community_memberships u
          WHERE u.member_id = NEW.borrower
            AND u.community_id = l.community
      )
      AND EXISTS (
          SELECT 1 FROM community_memberships u
          WHERE u.member_id = NEW.provider
            AND u.community_id = l.community
      );

    GET DIAGNOSTICS affected = ROW_COUNT;

    IF affected <> 1 THEN
        RAISE EXCEPTION
            'Marketplace inventory reservation failed';
    END IF;

    RETURN NEW;
END;
$function$;

COMMIT;
