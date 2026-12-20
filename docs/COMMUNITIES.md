# Private communities

Registration asks for name, email and password only. No deployment-wide join
code is required. Existing accounts and their original memberships are preserved.
Existing sessions must sign in again once after upgrading.

New accounts land on **Find your community**, where members can create a private
community or redeem a code. A creator becomes its owner; an ordinary invited
member cannot issue or revoke invitations. Owners receive community-scoped
dispute and overdue-receipt controls, not deployment-wide reset authority.

Use **My Communities** to create or join additional communities, select another
workspace, view its members, and manage invitations where authorized. Each
switch issues a fresh session token scoped to the selected community, clears the
prior workspace UI and reconnects live updates. A second tab that already has
a valid token for another membership remains in that workspace.

Invitation codes are generated randomly and displayed once. Only a SHA-256 hash
is stored. Codes can last 1, 7 or 30 days in the UI; revoked or expired codes
cannot admit new members. Codes can be used by multiple invitees until expiry
or revocation. Repeated joins don't count twice. Revocation doesn't remove
members. The active invite limit is 20 per community; creation and membership
limits also apply.

Transactions, listings, requests, reservations, dispute data and reputation are
scoped to the chosen community. The notifications inbox is account-wide and
contains the signed-in user's own notifications across communities. Membership
checks are used by API negotiation actions, worker checks and the marketplace
inventory trigger; the legacy User.communityId column is only a preferred
workspace.

The deployment-owner reset removes all ordinary accounts, ordinary memberships,
invitations and activity while preserving global administrator accounts and their
memberships plus community definitions. A community owner is not automatically a
global administrator. Community deletion, member removal, leadership transfers,
public discovery and email verification are not included. This update is intended
for the local development deployment; public signup requires further abuse,
security and operational hardening.

Run CI smoke tests only against disposable databases. For pre-upgrade backups,
restore against the matching old schema (the earlier reset recovery script
requires the exact migration set).
