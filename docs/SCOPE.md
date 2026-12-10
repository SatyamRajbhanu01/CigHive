# Scope and acceptance status
All features below are source implementations, not verified runtime results.

| Requirement | Status |
|---|---|
| Registration/login, invitation, password hashing | Implemented baseline; single seeded community |
| Organization/community schema | Partial; no campus/block/floor, onboarding or admin RBAC |
| Ask, editable hybrid AI parsing | Implemented baseline; no category/urgency/condition extraction |
| Request offers and acceptance | Implemented baseline |
| Borrowing handover, due reminders, return confirmation | Implemented baseline; no disputes, cancellation, extensions |
| Marketplace sale/wanted/availability listings | Partial; purchase through BUY requests, no direct listing checkout/interest |
| Real-time refresh, persisted notifications | Partial; generic refresh broadcast, no targeted match alerts |
| Semantic hybrid matching | Not implemented; keyword ranking and budget/intent filtering only |
| pgvector | Extension enabled; embeddings not implemented |
| Demand Radar | Observed request counts only; supply gap, forecasting deferred |
| Reliability | Return points only; no comprehensive score or moderation |
| Admin, moderation, audit | Not implemented |
| Security | Baseline only; tenant scope checks, parameterized SQL, hashing, rate limits; no security audit, refresh sessions, upload subsystem |
| Frontend | Responsive custom CSS; Tailwind/shadcn not included |
| Prisma | Migration runner and partial User schema; domain queries use parameterized pg, full Prisma mapping deferred |
| Worker | BullMQ periodic reminders and expiration; no durable outbox |
| Observability, IaC, production deployment | Not implemented |
| Testing | Smoke script provided; live execution and comprehensive tests pending |

No claim of complete master specification coverage. Remaining work is necessary before a production release.
