# PostHog Bun example

A minimal `Bun.serve` API with PostHog. Bun apps use `posthog-node`.

```bash
bun install
cp .env.example .env   # add your project token
bun run build          # bundles to dist/ and uploads source maps with hog
bun run start
curl -H 'X-POSTHOG-DISTINCT-ID: user-1' localhost:3000/orders/42   # captures order_viewed
curl localhost:3000/orders/broken   # throws, captured as an exception
```

- `enableExceptionAutocapture` captures errors that `Bun.serve` handlers throw, with the request. Don't call `captureException` in `error()`.
- `build` runs `hog error-tracking process ./dist --delete-after --no-fail`, so stack traces resolve to `src/`.
- Bun loads `.env` for the app, but not for package scripts: hog logs in with `hog auth login` or `HOG_PERSONAL_API_KEY`.
