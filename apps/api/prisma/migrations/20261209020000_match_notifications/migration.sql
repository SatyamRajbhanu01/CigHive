BEGIN;

CREATE TABLE IF NOT EXISTS match_notifications (
    request_id text NOT NULL REFERENCES requests(id),
    listing_id text NOT NULL REFERENCES listings(id),
    score double precision NOT NULL,
    matching_mode text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),

    PRIMARY KEY (request_id, listing_id),

    CHECK (score >= 0 AND score <= 1),

    CHECK (
        matching_mode IN ('HYBRID', 'KEYWORD')
    )
);

CREATE INDEX IF NOT EXISTS match_notifications_created_idx
ON match_notifications(created_at);

COMMIT;
