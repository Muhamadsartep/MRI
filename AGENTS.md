# AGENTS.md — Instructions for AI coding assistants

This repository is a production RIS/PACS system (React + Vite frontend, Express 5 + Prisma 7 + PostgreSQL backend,
Orthanc PACS). Follow these rules on **every** task.

## 1. Read before you change
Before any architectural, **database schema**, **API route**, **authentication/role**, **environment variable** or
**Orthanc** (`docker-compose.yml`, `orthanc/`) change, **read [`SYSTEM_ARCHITECTURE.md`](./SYSTEM_ARCHITECTURE.md)**.
It is the source of truth for the data model, roles, DICOM workflows, API surface and deployment.

## 2. Keep the blueprint current
Whenever you add, remove or change any of the following, **update `SYSTEM_ARCHITECTURE.md` in the same task** —
a change that isn't documented there is unfinished:
- Prisma models, fields, relations, indexes or migrations
- API endpoints, their roles, query/body parameters or response shapes
- Environment variables or ports
- Workflows (auto-push, upload dedup, signing/locking/addenda, QR verification, accounting, deletion, assignment)
- UI portals/routes or the Orthanc/Docker configuration

## 3. Verify before finishing
Run all three and make sure they finish with **zero errors**:

```
cd backend  && tsc --noEmit
cd backend  && npm run build
cd frontend && npm run build
```

(On Windows PowerShell run them as separate commands, e.g. `Set-Location backend; npx tsc --noEmit`, because `&&`
is not available in Windows PowerShell 5.)

## Project rules worth remembering
- Never weaken auth: every `/api` route needs the right `requireRole`; `/ohif`, `/dicom-web`, `/wado` stay behind
  the login-protected proxy.
- Signed reports are immutable (`lockedAt`); corrections go through `CaseAddendum`.
- Schema changes need a Prisma migration (`npm run prisma:migrate` in `backend`) — never edit the database by hand.
- Don't commit secrets or `.env` files; `JWT_SECRET` and `ORTHANC_WEBHOOK_SECRET` are required in production.
