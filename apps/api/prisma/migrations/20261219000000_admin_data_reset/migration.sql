BEGIN;

-- No foreign key to the actor: a later demotion/deletion must not destroy
-- the administrative record. The application never returns the ciphertext.
CREATE TABLE admin_data_resets (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    counts JSONB NOT NULL,
    backup_iv BYTEA NOT NULL CHECK (octet_length(backup_iv)=12),
    backup_tag BYTEA NOT NULL CHECK (octet_length(backup_tag)=16),
    backup_ciphertext BYTEA NOT NULL CHECK (octet_length(backup_ciphertext)>0),
    backup_sha256 TEXT NOT NULL CHECK (char_length(backup_sha256)=64)
);

CREATE INDEX admin_data_resets_created_idx
ON admin_data_resets(created_at DESC);
COMMIT;
