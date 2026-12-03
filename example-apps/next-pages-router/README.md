# PostHog Next.js pages router example

This is a [Next.js](https://nextjs.org) Pages Router example demonstrating PostHog integration with product analytics, session replay, feature flags, and error tracking.

## Features

- **Product Analytics**: Track user events and behaviors
- **Session Replay**: Record and replay user sessions
- **Error Tracking**: Capture and track errors
- **User Authentication**: Demo login system with PostHog user identification and session restore
- **Server-side & Client-side Tracking**: Examples of both tracking methods
- **Reverse Proxy**: PostHog ingestion through `postHogMiddleware({ proxy: true })`

## Getting Started

### 1. Install Dependencies

```bash
npm install
# or
pnpm install
```

### 2. Configure Environment Variables

Copy `.env.example` to `.env.local` in the root directory and fill in your PostHog project token:

```bash
NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN=
NEXT_PUBLIC_POSTHOG_HOST=https://us.i.posthog.com
```

Get your PostHog project token from your [PostHog project settings](https://app.posthog.com/project/settings). `.env.example` lists the variable names. If the token is missing, the app still builds and runs, and `@posthog/next` logs a warning instead of initializing PostHog.

### 3. Run the Development Server

```bash
npm run dev
# or
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the app.

## Project Structure

```
src/
├── components/
│   └── Header.tsx           # Navigation header with auth state
├── contexts/
│   └── AuthContext.tsx      # Authentication context with PostHog integration
├── lib/
│   └── posthog-server.ts    # Server-side PostHog helper via createPostHog()
├── middleware.ts            # Reverse proxy and anonymous cookie seeding via postHogMiddleware()
├── pages/
│   ├── _app.tsx             # App wrapper with PostHogProvider & PostHogPageView
│   ├── _document.tsx        # Document wrapper
│   ├── index.tsx            # Home/Login page
│   ├── burrito.tsx          # Demo feature page with event tracking
│   ├── profile.tsx          # User profile with error tracking demo
│   └── api/
│       └── auth/
│           └── login.ts     # Login API with server-side tracking
└── styles/
    └── globals.css          # Global styles
```

## Key Integration Points

### Client-side initialization (src/pages/_app.tsx)

```tsx
import type { AppProps } from "next/app";
import { PostHogPageView, PostHogProvider } from "@posthog/next/pages";

export default function App({ Component, pageProps }: AppProps) {
  return (
    <PostHogProvider
      clientOptions={{
        api_host: "/ingest",
        debug: process.env.NODE_ENV === "development",
      }}
    >
      <PostHogPageView />
      <Component {...pageProps} />
    </PostHogProvider>
  );
}
```

### User identification and logout (AuthContext.tsx)

Use `usePostHog()` from `@posthog/next` to identify with the user's stable UUID on login and when restoring a persisted session on reload, keep `username` in person properties rather than `capture()` event properties, and capture `user_logged_out` before calling `reset()`:

```typescript
const posthog = usePostHog();

posthog.identify(user.id, {
  username: user.username,
});

posthog.capture('user_logged_in', {
  login_method: 'username',
});

// On logout from an authenticated session, capture before reset()
posthog.capture('user_logged_out');
posthog.reset();
```

### Event tracking (burrito.tsx)

```typescript
const posthog = usePostHog();

posthog.capture('burrito_considered', {
  total_considerations: nextCount,
});
```

### Error tracking (profile.tsx)

```typescript
const posthog = usePostHog();

posthog.captureException(error);
```

### Server-side tracking (api/auth/login.ts)

```typescript
const posthog = await getPostHog({
  req,
  res,
  query: req.query,
  resolvedUrl: req.url ?? '',
});
await posthog
  .captureImmediate({
    distinctId: user.id,
    event: 'server_login',
    properties: {
      isNewUser,
      source: 'api',
    },
  })
  .catch(() => {});
```

## Reverse proxy

Ad blockers drop events sent to PostHog's domain. This example sends events through your own domain instead using `postHogMiddleware({ proxy: true })` in `src/middleware.ts` (use `src/proxy.ts` or `proxy.ts` on Next.js 16+). `postHogMiddleware` rewrites `/ingest/static/*` and `/ingest/array/*` to PostHog's assets host and every other `/ingest/*` request to PostHog's ingestion host, while also seeding the anonymous identity cookie on first visit. `<PostHogProvider>` sets `clientOptions={{ api_host: "/ingest" }}` and derives `ui_host` automatically from `NEXT_PUBLIC_POSTHOG_HOST`. `skipTrailingSlashRedirect: true` in `next.config.ts` stops Next.js from redirecting PostHog's trailing-slash API paths.

The proxy follows the region in `NEXT_PUBLIC_POSTHOG_HOST`: `https://us.i.posthog.com` or `https://eu.i.posthog.com`, so an EU project only needs to set `NEXT_PUBLIC_POSTHOG_HOST`. You can customize the path prefix with `postHogMiddleware({ proxy: { pathPrefix: "/e" } })` and matching `clientOptions={{ api_host: "/e" }}`. If your host doesn't support middleware rewrites, use the [managed reverse proxy](https://posthog.com/docs/advanced/proxy/managed-reverse-proxy).

## Pages router differences from app router

This example uses Next.js Pages Router instead of App Router. Key differences:

1. **File-based routing**: Pages in `src/pages/` instead of `src/app/`
2. **_app.tsx**: Custom App component wraps all pages
3. **API Routes**: Located in `src/pages/api/`
4. **No 'use client'**: All pages are client-side by default
5. **useRouter**: From `next/router` instead of `next/navigation`
6. **Head component**: Using `next/head` for metadata instead of `metadata` export

## Learn More

- [PostHog Documentation](https://posthog.com/docs)
- [Next.js Pages Router Documentation](https://nextjs.org/docs/pages)
- [PostHog Next.js Integration Guide](https://posthog.com/docs/libraries/next-js)

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new).

Check out the [Next.js deployment documentation](https://nextjs.org/docs/pages/building-your-application/deploying) for more details.
