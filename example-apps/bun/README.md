# PostHog Bun Example: Todo API

A small `Bun.serve` server demonstrating PostHog integration for apps that run on [Bun](https://bun.sh). Bun apps use the PostHog Node.js SDK, `posthog-node`.

## Purpose

This example serves as:

- **Verification** that the context-mill wizard works for Bun projects
- **Reference implementation** of PostHog best practices for Bun servers
- **Working example** you can run and modify

## Features

- **Event capture**: tracks user actions with `posthog.capture()` when a `user_id` is supplied, and skips capture when missing rather than falling back to `anonymous`
- **User identification**: `POST /login` calls `posthog.identify()` once on login with a stable UUID primary key
- **Feature flags**: gates the stats endpoint detail level with `posthog.evaluateFlags()`
- **Error tracking**: `enableExceptionAutocapture` captures uncaught exceptions, unhandled rejections, and every error a `Bun.serve` handler throws (posthog-node 6.9.0 or later). Bun still answers with the app's `error` handler
- **Source maps**: the `build` script bundles with `bun build --sourcemap=external` and runs `hog error-tracking process ./dist --delete-after`, so stack traces from the minified bundle resolve to `src/`
- **Graceful shutdown**: flushes pending events with `await posthog?.shutdown(3000)` on SIGINT and SIGTERM

## Quick start

```bash
bun install
cp .env.example .env   # add your PostHog project token
bun run dev            # runs src/index.ts with watch mode
```

For production:

```bash
bun run build          # bundles to dist/ and uploads source maps
bun run start          # runs dist/index.js
```

Bun loads `.env` into `process.env` when the app starts, so the app needs no `dotenv`. Bun does not load `.env` for the commands a `package.json` script runs, so `hog` in the `build` script reads its login from `hog auth login`, `HOG_PERSONAL_API_KEY` in the environment, or `--dotenv-file .env`.

## What gets tracked

| Event | Properties | Purpose |
|-------|-----------|---------|
| `user_logged_in` | `login_method`, `is_new_user` | When a user logs in on `POST /login` |
| `todo_added` | `todo_id`, `todo_length`, `total_todos` | When a todo is created |
| `todos_viewed` | `total_todos`, `completed_todos` | When todos are listed |
| `todo_completed` | `todo_id`, `time_to_complete_hours` | When a todo is completed |
| `stats_viewed` | `total`, `completed`, `pending` | When stats are requested |
| `$exception` | `$exception_source: bun.serve`, `$request_method`, `$user_agent` | When a handler throws |

## Code structure

```
example-apps/bun/
├── src/index.ts         # Bun.serve routes with PostHog tracking
├── src/posthog.ts       # Client setup and helpers
├── package.json         # Scripts: dev, build (bundle + source maps), start
├── posthog.json         # hog's host and project ID
└── .env.example         # Environment variable template
```

## Patterns

### 1. One client, exception autocapture on

```ts
import { PostHog } from 'posthog-node'

const projectToken = process.env.POSTHOG_PROJECT_TOKEN?.trim()
export const posthog = projectToken
    ? new PostHog(projectToken, {
          host: process.env.POSTHOG_HOST || 'https://us.i.posthog.com',
          enableExceptionAutocapture: true,
      })
    : null
```

### 2. Bun.serve errors need no capture call

posthog-node wraps the `fetch` and `routes` handlers of `Bun.serve`. A handler that throws is captured with the request's properties, then Bun calls the app's `error` handler as before. Frameworks that answer errors themselves, such as Hono's `app.onError` or Elysia's `onError`, need `posthog.captureException(error)` in that handler, and a server started by `export default { fetch }` never goes through `Bun.serve`'s wrapper.

### 3. Source maps from `bun build`

Bun writes a `//# debugId=` comment into each bundle and its map. posthog-node sends that ID with each frame, and `hog error-tracking process` uploads the map under it. `--delete-after` removes the maps, because Bun applies a map it finds next to a bundle at run time.

### 4. Graceful shutdown

```ts
process.on('SIGTERM', async () => {
    await server.stop()
    await posthog?.shutdown(3000)
    process.exit(0)
})
```
