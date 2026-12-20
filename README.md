# CigHive ⬡

### Ask. Match. Exchange.

CigHive is an AI-powered community resource exchange platform
that helps people borrow, buy, sell and share everyday resources
within their private communities.

## Local Access

| Service | URL |
|---|---|
| CigHive Website | [http://localhost:3000](http://localhost:3000) |
| Backend API | [http://localhost:4000](http://localhost:4000) |
| Swagger API Documentation | [http://localhost:4000/docs](http://localhost:4000/docs) |
| API Health Check | [http://localhost:4000/health](http://localhost:4000/health) |
| Ollama Local AI (optional) | [http://localhost:11434](http://localhost:11434) |
| Ollama Models | [http://localhost:11434/api/tags](http://localhost:11434/api/tags) |

These URLs require the application to be running locally.
They are not publicly hosted addresses.

## Features

- AI-powered semantic resource matching
- Natural language requests
- Open user registration
- Private multi-community workspaces
- Community creation and invitation management
- Community switching and data isolation
- Marketplace buying and selling
- Price negotiations and counteroffers
- Smart resource availability and reservations
- Borrowing, handover and return management
- Automated reminders and deadline escalation
- Dispute resolution and recovery
- Transaction timelines and reliability tracking
- Real-time synchronization with polling fallback
- Protected administrator data management
- Responsive Honeycomb UI

## Technology Stack

| Component | Technology |
|---|---|
| Frontend | Next.js, React, TypeScript |
| Backend | NestJS, REST API, Swagger |
| AI | FastAPI, Ollama, OpenAI |
| Database | PostgreSQL, Prisma, pgvector |
| Background Processing | Redis, BullMQ |
| Real-Time Communication | Socket.IO |
| Infrastructure | Docker Compose |
| CI | GitHub Actions |

## Getting Started

Prerequisites: Git and Docker Desktop with Docker Compose.
Ollama is optional for local AI.

```bash
git clone https://github.com/SatyamRajbhanu01/CigHive.git
cd CigHive
cp -n .env.example .env
```

For a new installation, configure secure POSTGRES_PASSWORD
and JWT_SECRET values in .env before starting.
Never commit credentials or the .env file.

```bash
docker compose up -d --build
docker compose ps
```

Open [CigHive](http://localhost:3000).

Register an account and create or join a private community.
No invitation code is required during registration.

## Internal Docker Services

| Service | Address |
|---|---|
| PostgreSQL | db:5432 |
| Redis | redis:6379 |
| FastAPI AI Service | http://ai:8000 |

These services communicate through the private Docker network.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Project Scope](docs/SCOPE.md)
- [Community Management](docs/COMMUNITIES.md)
- [Administrator Data Management](docs/ADMIN-DATA-RESET.md)
- [GitHub Actions](https://github.com/SatyamRajbhanu01/CigHive/actions)

## Project Status

Implemented local development workflows have passed automated
build and integration checks. Public cloud deployment and
production-scale testing remain future work.

## Developer

**Satyam Rajbhanu**

[GitHub Profile](https://github.com/SatyamRajbhanu01)
