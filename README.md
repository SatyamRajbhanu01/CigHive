# CigHive

**Ask. Match. Exchange.**

An AI-powered community platform for borrowing, buying, selling
and sharing resources with people around you.

## Features

- AI-powered resource matching
- Create and join private communities
- Marketplace and price negotiation
- Borrowing and reservations
- Real-time notifications
- Community and administrator dashboards

## Localhost

| Service | URL |
|---|---|
| Website | [localhost:3000](http://localhost:3000) |
| Backend API | [localhost:4000](http://localhost:4000) |
| API Documentation | [localhost:4000/docs](http://localhost:4000/docs) |
| API Health | [localhost:4000/health](http://localhost:4000/health) |
| Ollama (optional) | [localhost:11434](http://localhost:11434) |
| AI Models | [localhost:11434/api/tags](http://localhost:11434/api/tags) |

## Tech Stack

- **Frontend:** Next.js, React, TypeScript
- **Backend:** NestJS, FastAPI
- **Database:** PostgreSQL, Prisma, pgvector
- **AI:** Ollama, OpenAI
- **Real-time:** Redis, Socket.IO
- **DevOps:** Docker, GitHub Actions

## Run Locally

Requires Git and Docker Desktop.

    git clone https://github.com/SatyamRajbhanu01/CigHive.git
    cd CigHive
    cp -n .env.example .env

Configure the database password and JWT secret in `.env`, then run:

    docker compose up -d --build

Open http://localhost:3000 to get started.

Currently available for local development.

## Developer

[Satyam Rajbhanu](https://github.com/SatyamRajbhanu01)
