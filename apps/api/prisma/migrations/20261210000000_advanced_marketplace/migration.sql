
-- Advanced marketplace listing metadata

ALTER TABLE listings
    ADD COLUMN category TEXT NOT NULL DEFAULT 'OTHER',
    ADD COLUMN item_condition TEXT NOT NULL DEFAULT 'UNSPECIFIED',
    ADD COLUMN negotiable BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN currency TEXT NOT NULL DEFAULT 'INR',
    ADD COLUMN sold_at TIMESTAMPTZ,
    ADD COLUMN archived_at TIMESTAMPTZ,
    ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;

ALTER TABLE listings
    ADD CONSTRAINT listings_category_check
    CHECK (
        category IN (
            'ELECTRONICS',
            'BOOKS_STUDY',
            'FURNITURE',
            'CLOTHING',
            'SPORTS',
            'STATIONERY',
            'KITCHEN',
            'TOOLS',
            'PERSONAL_CARE',
            'ACCESSORIES',
            'OTHER'
        )
    );

ALTER TABLE listings
    ADD CONSTRAINT listings_condition_check
    CHECK (
        item_condition IN (
            'NEW',
            'LIKE_NEW',
            'GOOD',
            'FAIR',
            'POOR',
            'UNSPECIFIED'
        )
    );

ALTER TABLE listings
    ADD CONSTRAINT listings_currency_check
    CHECK (currency IN ('INR'));

ALTER TABLE listings
    ADD CONSTRAINT listings_revision_check
    CHECK (revision >= 1);

ALTER TABLE listings
    ADD CONSTRAINT listings_sold_timestamp_check
    CHECK (
        sold_at IS NULL
        OR (kind = 'SALE' AND status = 'SOLD')
    );

-- Marketplace discovery indexes

CREATE INDEX marketplace_category_idx
    ON listings(community, category, created_at DESC)
    WHERE kind IN ('SALE','WANTED')
      AND status = 'OPEN';

CREATE INDEX marketplace_price_idx
    ON listings(community, price)
    WHERE kind IN ('SALE','WANTED')
      AND status = 'OPEN';

CREATE INDEX marketplace_owner_idx
    ON listings(owner, community, updated_at DESC)
    WHERE kind IN ('SALE','WANTED');

CREATE INDEX marketplace_condition_idx
    ON listings(community, item_condition)
    WHERE kind = 'SALE'
      AND status = 'OPEN';

