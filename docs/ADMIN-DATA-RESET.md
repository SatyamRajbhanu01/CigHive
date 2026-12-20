# Deployment-owner data management

The Admin Data tab is an intentionally broad, **deployment-wide reset**. It is
not a community administrator's normal moderation tool.

## Enable it once

Set `DATA_RESET_ADMIN_ID` in the deployment's private `.env` to the existing
administrator's exact database ID. Leave it blank to disable the reset. Never
put the private `.env` or database backups in Git. Rebuild the API and web and
recreate them with the updated Compose environment. API startup applies migration
`20261219000000_admin_data_reset`.

Open the existing CigHive UI, sign in as the selected administrator, and choose
**Admin Data**. Load the preview, reconcile any real-world handovers,
acknowledge the consequences, type `RESET ALL DATA`, and re-enter the account
password. The preview expires after five minutes; changed counts require another
preview. The app never automatically retries a reset.

The data reset deletes all activity (including administrator-authored activity)
and all non-ADMIN users across all communities, not just the current community.
It also removes community invitation codes and ordinary memberships; administrator memberships and community definitions are retained.
It preserves every platform administrator record, organizations and community
configuration, database schema, migrations, triggers, code, and services.
Ordinary users must register again. This is administrative data erasure, not a
physical resource return or payment refund.

The global reset remains usable only by the configured database ID with a
current ADMIN role. Other admins retain their existing community-scoped dispute
and marketplace controls. A data reset locks affected tables briefly; lock
timeouts cause a rollback and require another preview.

## Recovery and privacy

The reset writes an encrypted compressed logical snapshot and a non-sensitive
count/actor audit entry in `admin_data_resets` in the **same transaction**.
The snapshot includes removed ordinary account records (password hashes, not
plaintext passwords) and activity data. It is not returned over the HTTP API.
It uses AES-256-GCM, with a purpose-separated key derived from the deployment's
original JWT secret. Keep that secret private and available until recovery is
no longer needed. Backups retain erased data; restrict DB access and maintain a
retention policy. This snapshot is not an off-site disaster recovery backup:
continue taking independent PostgreSQL dumps, keeping them out of Git.

For owner-only emergency recovery, with writes paused and no new ordinary users
or activity, use the snapshot ID shown by the dashboard:

```sh
docker compose exec -T api node scripts/restore-admin-reset.cjs SNAPSHOT_ID --confirm-empty-restore
```

Restore requires the original encryption secret, matching migration set (including the multi-community migration for newer snapshots), and
an empty activity database; all existing administrators must still be present.
It restores removed records atomically, preserves administrator rows, and
re-enables both marketplace transition triggers before commit. It never merges
with or overwrites new activity. This exceptional operator recovery command is
not required for day-to-day resets. Verify backups/restoration in an isolated
database before relying on them in production.
