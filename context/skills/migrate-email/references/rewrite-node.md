---
title: Send with posthog-node
description: The PostHog side of a moved site in JavaScript or TypeScript on Node.js
---

# Send with posthog-node

For a site in JavaScript or TypeScript that runs on a server: Node.js, or an edge runtime such as Cloudflare Workers or Vercel Edge Functions, which posthog-node also supports. A site that runs in the browser never sends email: the secret key stays on the server.

## Install

Install or upgrade `posthog-node` to its latest release with the project's package manager. A site that sends a component renders it with `render` from `react-email` from version 6 on. When the app has `react-email` 6 or later only as a dev dependency, such as for its preview, and the site imports `render` from it, move it to `dependencies`, so a deployment install that leaves out dev dependencies still has `render`. Before it, `render` comes from `@react-email/components` or `@react-email/render`, whichever the app has. Add `@react-email/render` when the app has an older React Email package that exports no `render`, such as `react-email` before version 6, which is only the preview tool. Add `react-email` when the app has no React Email package. `template-to-code.md` says what an email brought into the code adds.

## The client

```js
import { PostHog } from 'posthog-node'

export const posthog = new PostHog(process.env.POSTHOG_PROJECT_TOKEN, {
    host: process.env.POSTHOG_HOST,
    secretKey: process.env.POSTHOG_PROJECT_SECRET_API_KEY,
    enableLocalEvaluation: false,
    migratedFrom: '<provider>', // only when the client options take it
})
```

- The client polls feature flag definitions with the secret key, so a client that only sends email sets `enableLocalEvaluation: false`.
- The app host option is `appHost`.
- On an edge runtime without `process.env`, read the variables the way the app reads its provider key, such as from a Worker's `env`.

## The send

- Code send: `posthog.emails.send({ templateKey, to, subject, html, text, distinctId, idempotencyKey })`, with `from`, `replyTo`, `sensitive`, and `tracking` optional. `tracking` takes `true`, `false`, or `{ opens, clicks, engagement }`. Open tracking off is `tracking: { opens: false }`. `captureEngagement` is deprecated: use `tracking: { engagement: false }`. Sensitive is `sensitive: true`.
- `replyTo` takes one address or a list of addresses.
- Files: `attachments: [{ filename, content, contentType, contentId }]`, up to 10, with `contentType` and `contentId` optional. `content` is a Buffer, a `Uint8Array`, or a Base64 string: pass a file's text as `new TextEncoder().encode(text)`, and an `ArrayBuffer`, such as `await response.arrayBuffer()` gives, as `new Uint8Array(arrayBuffer)`: both work in every runtime the SDK runs in, and some edge runtimes have no global `Buffer`. The SDK refuses an `ArrayBuffer` itself. A release whose send has no attachments field doesn't take files yet: upgrade as Step 7 says, and when the latest release has none either, the site stays.
- Template send: `posthog.emails.send({ to, templateId, templateData, distinctId, idempotencyKey })`.
- Scheduled time: `scheduledAt`, a `Date` or an ISO 8601 string with a UTC offset, in either form.
- Batch: `posthog.emails.batch(email, recipients)`, with the code form's fields, or `templateId` and `templateData`, in `email`, and `[{ to, distinctId, templateData, idempotencyKey }]` in `recipients`, where `templateData` is only for a template batch. It answers `{ data, error }`, with a result per recipient in `data.results`, or in `error.results` when PostHog refused or didn't answer the whole request. Both come with newer releases, as `7-rewrite.md` says under "Set up the SDK": check the installed package for them, and read their exact arguments and answer there.
- A component the provider rendered, such as React Email, is rendered in the app with the `render` that "Install" names, and sent as `html`.

## A deadline

For a site whose request had its own deadline, as `7-rewrite.md` says under "Set up the client":

- The client's `emailRequestTimeoutMs` is the time each email request may take, 15000 by default, and `emailRequestMaxRetries` its retries, 2 by default. A send's `maxRetries: 0` turns its retries off.
- The send takes no abort signal, so a deadline needs a client of its own with `emailRequestTimeoutMs` set to it.

## The answer

- `posthog.emails.send` never throws on an API error: it returns `{ data, error }`. When the old call threw on an error, or the code checked an HTTP status, check `error` so the site fails the same way.
- `data.id` is the message ID.
- A network error that is left after the retries comes back as `error` with the code `network_error`. A bad argument comes back as `error` too, with a code that starts with `invalid_`.
- An error PostHog answered with a wait carries it as `error.retryAfterMs`, in milliseconds; it is unset when PostHog named none.
- `error.code` is PostHog's error code, such as `recipient_suppressed`. `error.name` is one of the coarse names that `7-rewrite.md` lists under "What every SDK's send takes and answers". `error.message` and `error.statusCode` are there too.
- Suppressed recipient: `if (error?.code === 'recipient_suppressed')`.
- A send with files can fail with `invalid_attachment`, `too_many_attachments`, or `message_too_large` before any request, and with `attachment_upload_failed` when a file's upload failed, whose `statusCode` is the file storage's status. Each sends nothing. Check that code before any branch on a status or an error name, as `7-rewrite.md` says under "Rewrite each site".

## A test

- posthog-node hashes each file with `crypto.subtle.digest`, which settles on a later turn of the event loop, after any timer a faked clock fires meanwhile. A test that fakes the clock and sends files replaces it for the test with a hash that settles at once: `const digest = vi.spyOn(crypto.subtle, 'digest').mockImplementation((_algorithm, data) => Promise.resolve(Uint8Array.from(createHash('sha256').update(ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data)).digest()).buffer))`, with `createHash` from `node:crypto`, and restores it after with `digest.mockRestore()`, which still works when a test's own `vi.restoreAllMocks()` ran first. Never write a hash of your own. When the tests' folder can't import `node:crypto`, as in Convex's `convex/` folder, whose lint refuses Node modules and whose typecheck has no Node types, put the stub in a test setup file outside that folder, such as `vitest.convex-setup.ts` at the root, set in a `beforeEach` and restored in an `afterEach`, and add it to the `setupFiles` of the test project that runs those tests. A fake of PostHog's email API that several test files share goes next to it, outside that folder, for the same reason.

## Check

The project's typecheck, such as its `typecheck` script or `tsc --noEmit`, or its build when it has no typecheck. For a site that renders a React Email component, also run the build when the project has one, so a runtime that can't load JSX fails here. When the sender loads JSX directly with no build, render the migrated email once in isolation on the part's runtime, as the trial does, as that check.
