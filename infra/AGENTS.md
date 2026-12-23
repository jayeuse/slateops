# Infrastructure Artifacts

- `supabase/` contains the pinned self-hosted Supabase Compose stack and its development and production overlays. Local development uses it through `./scripts/dev.py`. It supplies PostgreSQL; there is no standalone root PostgreSQL or pgweb service. Service and operator contract: `supabase/README.md`.
- Build `docker/backend.Dockerfile` with the repository root as context, because its `COPY` paths are root-relative; do not change the context. It builds the static frontend and packages it with the FastAPI runtime; the final image contains no Node.js runtime.
- Application images must not start provider services, apply Alembic migrations, provision database roles or Storage buckets, bootstrap users, or define hosted deployment. CI/operators own those steps.
- Never bake `BACKEND_URL`, frontend runtime configuration, or private/backend secrets into the image.
- `caddy/` contains production gateway artifacts. Caddy is for production and explicit production-level acceptance, not ordinary local development.
- Target: one full Compose stack per client (micro–medium SMB, on-premise first). Do not introduce fleet/orchestrated deployment into these artifacts.
- The Windows installer (`windows/installer/`) imports its own WSL2 Linux image with Docker Engine (`../packaging/linux-image/`); it does not use Docker Desktop. A native Linux server host has no install acceptance; do not describe it as supported.
- `/api/health` reports API-process liveness. `/api/ready` reports the required database, Auth, and Storage components, and the optional SMTP-configuration component, because email is set up after install (DEC-0041; `../docs/architecture/11-infrastructure.md`).
