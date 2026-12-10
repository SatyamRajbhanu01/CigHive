BEGIN;

ALTER TABLE listings
ADD COLUMN IF NOT EXISTS available_from timestamptz,
ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now(),
ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
ADD COLUMN IF NOT EXISTS expired_at timestamptz;

UPDATE listings
SET available_from = COALESCE(created_at, now())
WHERE kind = 'AVAILABLE'
AND available_from IS NULL;

CREATE TABLE IF NOT EXISTS availability_reservations (
    id text PRIMARY KEY,
    listing_id text NOT NULL REFERENCES listings(id),
    request_id text NOT NULL REFERENCES requests(id),
    requester text NOT NULL REFERENCES "User"(id),
    reserved_from timestamptz NOT NULL,
    reserved_until timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'PENDING',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CHECK (reserved_until > reserved_from),

    CHECK (status IN (
        'PENDING',
        'CONFIRMED',
        'ACTIVE',
        'COMPLETED',
        'CANCELLED',
        'EXPIRED'
    ))
);

CREATE UNIQUE INDEX IF NOT EXISTS
availability_active_reservation
ON availability_reservations(listing_id)
WHERE status IN ('PENDING', 'CONFIRMED', 'ACTIVE');

CREATE INDEX IF NOT EXISTS
availability_expiry_idx
ON listings(expires_at)
WHERE kind = 'AVAILABLE' AND status = 'OPEN';

CREATE INDEX IF NOT EXISTS
availability_start_idx
ON listings(community, available_from, expires_at)
WHERE kind = 'AVAILABLE';

CREATE INDEX IF NOT EXISTS
reservation_request_idx
ON availability_reservations(request_id);

CREATE INDEX IF NOT EXISTS
reservation_expiry_idx
ON availability_reservations(status, reserved_until);

COMMIT;
