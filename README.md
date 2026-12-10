# CigHive — Ask. Match. Exchange.

Development release 0.1.0. Integrated MVP source, **not a production-ready or fully implemented master specification**. Docker builds and runtime have not been verified in the delivery environment.

## Mac setup
Install/start Docker Desktop for Apple Silicon. From this directory:

```sh
test -f .env || cp .env.example .env
docker compose up --build -d
docker compose ps
docker compose logs --tail=100 api worker web ai
```

Open http://localhost:3000. Register with the invitation code configured in your local environment. Create two separate accounts in different browser profiles to exercise borrowing. API health: `curl http://localhost:4000/health`. Swagger: http://localhost:4000/docs (route discovery; request schemas not fully annotated). Database migration runs at API startup. Do not delete volumes to troubleshoot. Stop using `docker compose down` (no `-v`).

## Hybrid AI
Default `auto` tries OpenAI if configured, then Ollama, then a deterministic parser. To use Ollama on the Mac, install Ollama separately, run `ollama pull qwen2.5:3b`, and ensure its server is reachable at `host.docker.internal:11434` from Docker. If necessary configure Ollama binding carefully; do not expose it to an untrusted network. For cloud use set `OPENAI_API_KEY` locally in `.env`. Requests sent to cloud providers contain the user-entered description. Set `AI_PROVIDER=offline` to disable both. Parsing results are editable. Matching supports semantic embeddings with keyword fallback.

## Test
With services running and Node 22 installed locally, run `node tests/smoke.cjs`. This creates real test accounts and transactions in the configured development database. Do not run against production. No automatic cleanup is performed. If you change the invitation code, export `COMMUNITY_JOIN_CODE` before testing. The test has not been executed against a live stack in this environment.

## Troubleshooting
- Port conflicts: stop other applications using 3000 or 4000; frontend API URL is currently fixed to localhost:4000.
- API startup failure: inspect `docker compose logs api db`; check migration errors and database credentials. Existing volumes retain their initial credentials.
- AI fallback: inspect `docker compose logs ai`; no AI provider is required for the basic workflow.
- Worker: inspect `docker compose logs worker redis`; maintenance runs every minute.

## Security and scope
Local development only. Configure unique credentials through your local environment. Change secrets before any shared environment. Access tokens are held in browser memory and expire after two hours; refresh/session revocation is not implemented. No payments are collected. See `docs/SCOPE.md` for gaps and `docs/ARCHITECTURE.md` for decisions.
