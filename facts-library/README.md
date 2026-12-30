# Facts Library

A web app on HostHog. For now it holds what the rest is built on: the server, the database and the job queue.

```bash
pnpm install
pnpm dev    # http://localhost:4321, with its data in .data/. DEV_EMAIL sets who you are
pnpm test   # PGlite only
```

To run the Postgres tests too, start one and point the tests at it. Each test makes its own database and drops it.

```bash
docker run --rm -d -p 127.0.0.1:5432:5432 -e POSTGRES_PASSWORD=test postgres:18-alpine
TEST_DATABASE_URL=postgres://postgres:test@localhost:5432/postgres pnpm test
```

A schema change is a new numbered file in `migrations/`. Never edit one that's already on `main`.
