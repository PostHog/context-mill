# Add PostHog error tracking

Use this skill to add PostHog error tracking that captures and monitors exceptions in your application. Use it after implementing features or reviewing PRs to ensure errors are tracked with full stack traces and source maps. If PostHog is not yet installed, this skill also covers initial SDK setup. Supports any platform or language.

Supported platforms: React, Next.js, Web (JavaScript), Node.js, Python, PHP, Ruby, Ruby on Rails, Go, Elixir, Angular, Svelte, Nuxt, React Native, Flutter, iOS, Android, and Hono.

## Instructions

Before you edit anything, read `references/COMMANDMENTS.md`. It lists the rules every PostHog install follows: how to install the SDK, where to create the client, how to identify users, Content Security Policy and multi-platform apps, plus the rules for this framework.

Follow these steps IN ORDER:

STEP 1: Analyze the codebase and detect the platform.
  -
 Look for dependency files (package.json, pubspec.yaml, Podfile, Package.swift, requirements.txt, go.mod, Gemfile, composer.json, mix.exs, etc.) to determine the language and framework.
  -
 Look for lockfiles (pnpm-lock.yaml, package-lock.json, yarn.lock, bun.lockb, go.sum, pubspec.lock, Podfile.lock, Package.resolved, mix.lock) to determine the package manager.
  - Check for existing PostHog setup (SDK initialization, env vars, etc.). If PostHog is already installed and initialized, skip to STEP 4.

STEP 2: Research instrumentation. (Skip if PostHog is already set up.)
  2.1. Find the reference file below that matches the detected platform — it is the source of truth for SDK initialization, exception autocapture, and framework-specific error tracking patterns. Read it now.
  2.2. If no reference matches, fall back to your general knowledge and web search. Use posthog.com/docs as the primary search source.

STEP 3: Install and initialize the PostHog SDK. (Skip if PostHog is already set up.)
  - Add the PostHog SDK package for the detected platform. Do not manually edit package.json — use the package manager's install command.
  - If the project keeps more than one lockfile for the same manifest, such as a second Gemfile lock for another bundle, update each one.
  - Follow the framework reference for where and how to initialize.
  - For standalone `posthog-js`, set `defaults` to the preset the framework docs reference shows (the example projects can show an older preset). Unified framework SDKs such as `@posthog/next` apply their own framework defaults automatically (including `capture_exceptions: true` on the client).
  - For browser SDKs (`posthog-js`, `@posthog/next`), if the framework reference documents a reverse proxy for this framework, set it up as part of this change. Otherwise, suggest one in your final message: a reverse proxy keeps ad blockers from dropping events, and the `instrument-reverse-proxy` skill sets one up (https://posthog.com/docs/advanced/proxy.md).

STEP 4: Enable exception autocapture.
  - Follow the platform reference to enable exception autocapture. This automatically captures unhandled exceptions without additional code.
  - In Next.js with `@posthog/next`, client exception autocapture is on by default (`capture_exceptions: true`); for server-side process exception autocapture and request errors, import from `@posthog/next/instrumentation` (required for Pages Router-only Next.js 14 apps): `export { register, onRequestError } from '@posthog/next/instrumentation'` (or use `createRegister(...)` + `createOnRequestError(...)` for custom shared options, `registerPostHog()` / `captureRequestError(...)` when composing with an existing `register()` / `onRequestError`, and `withPostHogProxy` to wrap `proxy` / `middleware`).

STEP 5: Add manual error captures.
  - Identify error boundaries, catch blocks, and critical user flows where errors should be explicitly captured.
  - Add `posthog.captureException()` or the platform-equivalent at these locations (in Next.js with `@posthog/next`, use `<PostHogErrorBoundary>` from `@posthog/next` / `@posthog/next/pages` for React error boundaries, `captureGlobalError(error)` from `@posthog/next` in App Router `app/global-error.tsx`, `usePostHog()` in React components or `getClientPostHog()` in plain `.ts` client modules, and `getPostHog()` or `@posthog/next/server`'s `getServerPostHog()` on the server).
  - Do not alter the fundamental architecture of existing error handling. Make additions minimal and targeted.
  - You must read a file immediately before attempting to write it.

STEP 6: Upload source maps (frontend/mobile only).
  - Configure source map uploads so stack traces resolve to original source code, not minified bundles.
  - Follow the platform-specific reference for upload configuration (build plugins, CI scripts, etc.).
  - Uploads run hog, PostHog's CLI.
  - Commit a `posthog.json` at the project root with the PostHog app host and the project ID (`{ "host": "https://us.posthog.com", "projectId": 12345 }`, with your own values). hog reads the project from it. It never holds a key.
  - In CI on GitHub Actions, GitLab.com or Depot CI, hog logs in with the job's OIDC token after a person runs `hog ci setup --scope error_tracking:write` and an organization admin approves it. Use a personal API key in `HOG_PERSONAL_API_KEY` only elsewhere, such as other providers. For a build inside `docker build` or over SSH on those providers, prefer bringing the build output back to the runner and uploading it there with the OIDC token. A key inside the build is the fallback.

STEP 7: Set up environment variables.
  - Check if the project already has PostHog environment variables configured (e.g. in `.env`, `.env.local`, or framework-specific env files). If valid values already exist, skip this step.
  {{> project-token-and-host}}
  - Write these values to the appropriate env file using the framework's naming convention.
  - Reference these environment variables in code instead of hardcoding them (or omit the token prop when the framework SDK, such as `@posthog/next`, reads its standard env vars automatically).
  - List the key names in `.env.example`, or the env template the project already uses, with placeholder values, so the next developer knows what to set. Create `.env.example` if the project has none. Never put real values in it.
  - Read the keys as optional: a missing key must never break the build or boot. Follow the missing-configuration rule in `references/COMMANDMENTS.md`.

STEP 8: Verify and clean up.
  - Check the project for errors. Look for type checking or build scripts in package.json.
  - Ensure any components created were actually used.
  - Run any linter or prettier-like scripts found in the package.json, but ONLY on the files you have edited or created during this session. Never run formatting or linting across the entire project's codebase.

## Reference files

{references}

Each platform reference contains SDK-specific installation and manual capture patterns. Find the one matching the user's stack.

## Key principles

- **Environment variables**: Always use environment variables for PostHog keys. Never hardcode them.
- **Minimal changes**: Add error tracking alongside existing error handling. Don't replace or restructure existing code.
- **Autocapture first**: Enable exception autocapture before adding manual captures.
- **Source maps**: Upload source maps with hog so stack traces resolve to original source code, not minified bundles. `posthog.json` names the host and project for the upload.
- **Manual capture for boundaries**: Use `captureException()` at error boundaries and catch blocks for errors that don't propagate to the global handler.
