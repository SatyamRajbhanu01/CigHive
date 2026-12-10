# CigHive

**Ask. Match. Exchange.**

CigHive is a community resource exchange platform that helps people find, borrow and exchange everyday resources within their communities.

Instead of browsing through countless listings, members can describe what they need in natural language. CigHive connects them with relevant resources and people who can help.

## Features

- Natural language resource requests
- AI-powered semantic matching
- Community marketplace
- Temporary resource availability
- Smart reservations
- Borrowing and return management
- Automated reminders and notifications
- Borrowing extensions
- Dispute resolution
- Exchange history and reliability tracking

## How it works

Members submit a request describing what they need. The platform identifies relevant resources within their community and connects them with potential providers.

Once a match is accepted, CigHive manages the exchange lifecycle, including reservations, handovers, returns and reminders.

## Technology

| Component | Technology |
|---|---|
| Frontend | Next.js, React, TypeScript |
| Backend | NestJS |
| Artificial Intelligence | FastAPI, Ollama, OpenAI |
| Database | PostgreSQL, Prisma, pgvector |
| Background Processing | Redis, BullMQ |
| Real-time Communication | Socket.IO |
| Infrastructure | Docker |
| Continuous Integration | GitHub Actions |

## Architecture

CigHive uses a modular service architecture that separates application logic, AI processing, background operations and the user interface.

This approach allows individual services to evolve independently while maintaining a consistent exchange experience.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Project scope](docs/SCOPE.md)

## Status

CigHive is under active development.

Built by Satyam Rajbhanu.
