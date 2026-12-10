CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE requests
ADD COLUMN IF NOT EXISTS embedding vector(768);

ALTER TABLE listings
ADD COLUMN IF NOT EXISTS embedding vector(768);

ALTER TABLE requests
ADD COLUMN IF NOT EXISTS embedding_model text;

ALTER TABLE listings
ADD COLUMN IF NOT EXISTS embedding_model text;
