BEGIN;

CREATE TABLE marketplace_negotiations (
    id TEXT PRIMARY KEY,

    listing_id TEXT NOT NULL
        REFERENCES listings(id),

    community TEXT NOT NULL
        REFERENCES communities(id),

    buyer_id TEXT NOT NULL
        REFERENCES "User"(id),

    seller_id TEXT NOT NULL
        REFERENCES "User"(id),

    exchange_id TEXT UNIQUE
        REFERENCES exchanges(id),

    listing_revision INTEGER NOT NULL
        CHECK (listing_revision >= 1),

    listing_price INTEGER NOT NULL
        CHECK (listing_price BETWEEN 0 AND 10000000),

    current_price INTEGER NOT NULL
        CHECK (current_price BETWEEN 0 AND 10000000),

    agreed_price INTEGER
        CHECK (agreed_price BETWEEN 0 AND 10000000),

    last_proposed_by TEXT NOT NULL
        REFERENCES "User"(id),

    status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (
            status IN (
                'PENDING',
                'COUNTERED',
                'ACCEPTED',
                'REJECTED',
                'WITHDRAWN',
                'EXPIRED',
                'CANCELLED'
            )
        ),

    revision INTEGER NOT NULL DEFAULT 1
        CHECK (revision >= 1),

    expires_at TIMESTAMPTZ NOT NULL,

    accepted_at TIMESTAMPTZ,

    closed_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT negotiation_distinct_participants
        CHECK (buyer_id <> seller_id),

    CONSTRAINT negotiation_valid_proposer
        CHECK (
            last_proposed_by IN (buyer_id,seller_id)
        ),

    CONSTRAINT negotiation_valid_expiry
        CHECK (expires_at > created_at),

    CONSTRAINT negotiation_acceptance_consistency
        CHECK (
            (
                status='ACCEPTED'
                AND exchange_id IS NOT NULL
                AND agreed_price IS NOT NULL
                AND accepted_at IS NOT NULL
            )
            OR
            (
                status<>'ACCEPTED'
                AND exchange_id IS NULL
                AND agreed_price IS NULL
                AND accepted_at IS NULL
            )
        ),

    CONSTRAINT negotiation_closure_consistency
        CHECK (
            (
                status IN ('PENDING','COUNTERED')
                AND closed_at IS NULL
            )
            OR
            (
                status NOT IN ('PENDING','COUNTERED')
                AND closed_at IS NOT NULL
            )
        )
);

CREATE UNIQUE INDEX marketplace_active_buyer_idx
ON marketplace_negotiations(listing_id,buyer_id)
WHERE status IN ('PENDING','COUNTERED');

CREATE INDEX marketplace_negotiation_listing_idx
ON marketplace_negotiations(listing_id,status);

CREATE INDEX marketplace_negotiation_buyer_idx
ON marketplace_negotiations(
    community,buyer_id,updated_at DESC
);

CREATE INDEX marketplace_negotiation_seller_idx
ON marketplace_negotiations(
    community,seller_id,updated_at DESC
);

CREATE INDEX marketplace_negotiation_expiry_idx
ON marketplace_negotiations(expires_at)
WHERE status IN ('PENDING','COUNTERED');


CREATE TABLE marketplace_negotiation_events (
    id TEXT PRIMARY KEY,

    negotiation_id TEXT NOT NULL
        REFERENCES marketplace_negotiations(id),

    actor_id TEXT
        REFERENCES "User"(id),

    action TEXT NOT NULL
        CHECK (
            action IN (
                'CREATED',
                'COUNTERED',
                'ACCEPTED',
                'REJECTED',
                'WITHDRAWN',
                'EXPIRED',
                'CANCELLED'
            )
        ),

    previous_status TEXT,

    new_status TEXT NOT NULL
        CHECK (
            new_status IN (
                'PENDING',
                'COUNTERED',
                'ACCEPTED',
                'REJECTED',
                'WITHDRAWN',
                'EXPIRED',
                'CANCELLED'
            )
        ),

    price INTEGER
        CHECK (price BETWEEN 0 AND 10000000),

    note TEXT
        CHECK (char_length(note)<=500),

    revision INTEGER NOT NULL
        CHECK (revision>=1),

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    UNIQUE (negotiation_id,revision)
);

CREATE INDEX marketplace_negotiation_timeline_idx
ON marketplace_negotiation_events(
    negotiation_id,revision
);


ALTER TABLE exchanges
ADD COLUMN marketplace_listing_id TEXT
    REFERENCES listings(id);

ALTER TABLE exchanges
ADD CONSTRAINT exchange_marketplace_buy_only
CHECK (
    marketplace_listing_id IS NULL
    OR intent='BUY'
);

CREATE UNIQUE INDEX marketplace_exclusive_purchase_idx
ON exchanges(marketplace_listing_id)
WHERE marketplace_listing_id IS NOT NULL
  AND status<>'CANCELLED';

COMMIT;
