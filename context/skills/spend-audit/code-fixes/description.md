# Spend audit — code fixes

`apply-code-fixes` edits the repository from the `code_change` of every finding
whose `kind` is `saving` and whose `fixed_in` is `pr`. An `unpriced` finding is
never a code edit, even with a `code_change`: the notebook lists it for the
user. Each edit is the smallest change that implements the finding where it
points. Nothing else changes: no reformatting, no renamed symbols, no removed
capture calls, no new dependencies.

Read the file before you edit it. Confirm the pattern the finding named is
there; when it is not, skip the finding and say why in your handoff. Never read
PostHog hosts or tokens into source as literals; they come from the environment
the project already uses.

## Shapes by SDK

**Browser (`posthog-js`, or `@posthog/next` via `<PostHogProvider clientOptions={{ ... }}>` / `<ClientPostHogProvider clientOptions={{ ... }}>`)**, inside the existing `posthog.init(<token>, { ... })` or `clientOptions`
options object (serializable options):

```js
person_profiles: 'identified_only',   // identify-person-profiles-mode
autocapture: false,                    // events-autocapture-share, or an allowlist:
autocapture: { element_allowlist: ['button', 'a'] },
capture_pageleave: false,              // events-pageleave
capture_heatmaps: false,               // events-heatmaps
```

Dropping noisy exceptions with `before_send` (`errors-noisy-issues`), inside
client-side `posthog.init(<token>, { ... })`, Pages Router `@posthog/next/pages`
`<PostHogProvider clientOptions={{ ... }}>` in `pages/_app.tsx`, or App Router
`@posthog/next` `<ClientPostHogProvider clientOptions={{ ... }}>` in a
`'use client'` wrapper (such as `app/providers.tsx`):

```js
before_send: (event) => {              // errors-noisy-issues
  const NOISY_EXCEPTION_TYPES = ['ResizeObserverLoopError'] // the types the finding named
  if (event?.event === '$exception') {
    const types = event.properties?.$exception_types ?? []
    if (types.some((t) => NOISY_EXCEPTION_TYPES.includes(t))) return null
  }
  return event
},
```

In Next.js App Router with `@posthog/next`, `<PostHogProvider>` is a Server
Component, so function props like `before_send` cannot cross the RSC boundary.
Do not pass `before_send` inside App Router `<PostHogProvider clientOptions={{ ... }}>`.
Instead, replace server `<PostHogProvider>` in `app/layout.tsx` with a
`'use client'` wrapper (for example `app/providers.tsx`) that renders
`<ClientPostHogProvider clientOptions={{ ...existingClientOptions, before_send: ... }}>`
from `@posthog/next` — never nest both `<PostHogProvider>` and
`<ClientPostHogProvider>` in the same tree. Note that server-side
`bootstrapFlags` evaluation is only available on server `<PostHogProvider>`:
when the app uses `bootstrapFlags`, either pass server-evaluated flags via
`clientOptions.bootstrap` or leave `<PostHogProvider>` in place and recommend
PostHog project-level error-tracking suppression rules (`fixed_in: notebook`).

Guarding identify (`identify-duplicate-per-session`):

```js
if (!posthog._isIdentified()) {
  posthog.identify(user.id, { email: user.email })
}
```

Or move the call into the login success handler and add `posthog.reset()` to
logout. When the project wraps PostHog in a provider or hook, edit the wrapper,
not every call site.

Non-production hosts (`events-dev-hosts`, `errors-dev-hosts`), inside the
existing client-only `posthog.init(...)` options object:

```js
opt_out_capturing_by_default:
  // the exact hosts the finding measured
  ['localhost', '127.0.0.1', 'staging.example.com'].includes(window.location.hostname) ||
  window.location.hostname.endsWith('.local'),
```

Never evaluate `window.location.hostname` directly inside `<PostHogProvider clientOptions={{ ... }}>`
or `<ClientPostHogProvider clientOptions={{ ... }}>` in `app/layout.tsx`, `app/providers.tsx`, or `pages/_app.tsx`: it throws `ReferenceError: window is not defined`
during RSC/SSR, and a `typeof window !== 'undefined'` guard in App Router
`app/layout.tsx` always evaluates `false` on the server. Also never call
`posthog.opt_out_capturing()` for non-production host filtering in `@posthog/next`:
`@posthog/next` sets `opt_out_capturing_persistence_type: 'cookie'` and `posthog-js`
defaults `cross_subdomain_cookie: true`, so opting out on `staging.example.com`
writes a `.example.com` cookie (`__ph_opt_in_out_<token>=0`) that opts out production
too (across browser, middleware, and server), and `ClientPostHogProvider` initializes
during render before child effects run. Instead, for `@posthog/next`:

- **App Router (`app/layout.tsx`, Server Component)**: pass `opt_out_capturing_by_default`
  in `clientOptions` using a positive non-production server env check confirmed to
  exist in the deployment — such as `process.env.NODE_ENV !== 'production'` for local
  dev or `process.env.VERCEL_ENV === 'preview' || process.env.VERCEL_ENV === 'development'`
  on Vercel (never `!== 'production'` on an env var that can be unset on non-Vercel
  hosts) — and mirror the same boolean in `consent: { opt_out_capturing_by_default }`
  on `postHogMiddleware` and `createPostHog`. If the app uses `<ClientPostHogProvider>`
  inside a `'use client'` wrapper (`app/providers.tsx`), do not read server-only env vars
  like `process.env.VERCEL_ENV` directly in `app/providers.tsx` (they are stripped to
  `undefined` in browser bundles); either compute the boolean in Server Component
  `app/layout.tsx` and pass it as a prop, or use the client-bundled rule below. If no
  server env var distinguishes a staging hostname from production, recommend separate
  PostHog project tokens per environment (`fixed_in: notebook`) rather than runtime opt-out.
- **Pages Router (`pages/_app.tsx`, SSR + client-bundled) or App Router `'use client'` wrapper (`app/providers.tsx`)**:
  never read server-only env vars like `process.env.VERCEL_ENV` (stripped to `undefined`
  in browser bundles); use client-exposed env vars (`process.env.NODE_ENV !== 'production'`,
  `process.env.NEXT_PUBLIC_VERCEL_ENV === 'preview'`) or a `typeof window !== 'undefined'`
  hostname check inside `clientOptions.opt_out_capturing_by_default`.

Keep `posthog.init` running and the PostHog provider rendered on every host;
never wrap them in an environment check, since components that read PostHog
break without them. Never match a substring such as `dev` or `vercel.app`, and
never opt out the production host.

**Node (`posthog-node`, or `@posthog/next` server via `createPostHog({ options: { ... } })`, `@posthog/next/server`'s `getServerPostHog({ serverOptions: { ... } })`, or `@posthog/next/instrumentation`'s `createRegister({ serverOptions: { ... } })` / `registerPostHog({ serverOptions: { ... } })` in `instrumentation.ts`)**:

```js
const client = new PostHog(process.env.POSTHOG_KEY, {
  host: process.env.POSTHOG_HOST,
  personalApiKey: process.env.POSTHOG_PERSONAL_API_KEY, // flags-server-no-local-eval
  featureFlagsPollingInterval: 30000,                   // flags-polling-interval
})
// In @posthog/next: createPostHog({ options: { personalApiKey: process.env.POSTHOG_PERSONAL_API_KEY, featureFlagsPollingInterval: 30000 } }) (or getServerPostHog({ serverOptions: { ... } }) from @posthog/next/server outside HTTP requests)
// When instrumentation.ts calls register / createRegister / registerPostHog from @posthog/next/instrumentation (or @posthog/next), place shared posthog-node options in serverOptions there instead (and omit them from downstream Node createPostHog({ options }) / getServerPostHog({ serverOptions })), since register() initializes the cached shared client first.
client.capture({ distinctId, event, properties })      // flags-send-with-every-capture: no sendFeatureFlags: true
```

Check for `POSTHOG_PERSONAL_API_KEY` with `check_env_keys`. When the project
has an `.env.example` without it, add the name there with `set_env_values` and
an empty value; never write a key value.

**Python (`posthog-python`)**: `personal_api_key=os.environ["POSTHOG_PERSONAL_API_KEY"]`,
`poll_interval=30`, remove `send_feature_flags=True` from `capture()`.

**Server identify on every request** (`identify-on-every-request`): keep one
`identify()` or `$set` at signup or login. Delete the per-request `identify()`
or standalone `$set` call. When the handler sends `$set` inside an event it
captures anyway, keep that `capture()` and its event name and drop only the
`$set` properties.

**Mobile SDKs**: `personProfiles = .identifiedOnly` (iOS),
`personProfiles = PersonProfiles.IDENTIFIED_ONLY` (Android),
`person_profiles: 'identified_only'` (React Native). Replay sampling in mobile
config is a project setting first; only edit the client when the finding says
the code overrides it.

## Verify

Run the project's own typecheck, lint or build script when it defines one, on
the files you changed where the script allows it. Fix what your edit broke.
Do not run a project-wide formatter.

## Hand off

List every finding id you applied with `file` and a one-line description of the
edit, every id you skipped with the reason, and the verification you ran with
its outcome. The report writes the pull request body from this list.
