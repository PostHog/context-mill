# Add PostHog feature flags

Use this skill to put new or changed functionality behind a PostHog feature flag. Use it after implementing features or reviewing PRs to ensure safe rollouts with feature flag controls. If PostHog is not yet installed, this skill also covers initial SDK setup. Supports any platform or language.

Supported platforms: React, Next.js, React Native, Web (JavaScript), Node.js, Python, PHP, Ruby, Go, Java, Rust, .NET, Elixir, Android, iOS, Flutter, and the REST API.

## Instructions

Before you edit anything, read `references/COMMANDMENTS.md`. It lists the rules every PostHog install follows: how to install the SDK, where to create the client, how to identify users, Content Security Policy and multi-platform apps, plus the rules for this framework.

{{> skills-and-tools}}

Follow these steps IN ORDER. STEPS 1 to 3 make sure the install is right, STEP 4 creates the flag in PostHog, and STEPS 5 to 8 use it in code.

STEP 1: Analyze the codebase and detect the platform.
  - Look for dependency files (package.json, pubspec.yaml, Podfile, Package.swift, requirements.txt, go.mod, Gemfile, composer.json, mix.exs, etc.) to determine the language and framework.
  - Look for lockfiles (pnpm-lock.yaml, package-lock.json, yarn.lock, bun.lockb, go.sum, pubspec.lock, Podfile.lock, Package.resolved, mix.lock) to determine the package manager.
  - Find the code the flag will gate, and whether it runs on a server or in the browser or app.
  - Check for existing PostHog setup (SDK initialization, env vars, etc.). If PostHog is already installed and initialized, skip to STEP 3.

STEP 2: Install and initialize the PostHog SDK. (Skip if PostHog is already set up.)
  - Find the reference file below that matches the detected platform — it is the source of truth for SDK initialization, flag evaluation methods, and framework-specific patterns. Read it now. If no reference matches, fall back to your general knowledge and web search. Use posthog.com/docs as the primary search source.
  - Add the PostHog SDK package for the detected platform. Do not manually edit package.json — use the package manager's install command.
  - If the project keeps more than one lockfile for the same manifest, such as a second Gemfile lock for another bundle, update each one.
  - Follow the framework reference for where and how to initialize.
  - For standalone `posthog-js`, set `defaults` to the preset the framework docs reference shows (the example projects can show an older preset). Unified framework SDKs such as `@posthog/next` apply their own framework defaults automatically (`<PostHogProvider>` / `<ClientPostHogProvider>` with `<PostHogPageView />`).
  - For browser SDKs (`posthog-js`, `@posthog/next`), if the framework reference documents a reverse proxy for this framework (such as `postHogMiddleware({ proxy: true })` with `clientOptions={{ api_host: '/ingest' }}` in `@posthog/next`), set it up as part of this change. Otherwise, suggest one in your final message: a reverse proxy keeps ad blockers from dropping events, and the `instrument-reverse-proxy` skill sets one up (https://posthog.com/docs/advanced/proxy.md).

STEP 3: Make sure flags load for the right user.
  {{> flags-load-for-the-right-user}}

STEP 4: Create the flag in PostHog.
  - Pick a descriptive kebab-case key, such as `new-checkout-flow`.
  - If the PostHog MCP server is connected, look for the flag first with `feature-flag-get-definition-by-key`, or `feature-flag-get-all` when you only know part of the key. Otherwise create it with `create-feature-flag`. Use the release conditions the user asked for, and set `evaluation_runtime` to `server` or `client` when only one side checks the flag.
  - If no MCP server is available, instruct the user to create the flag in the PostHog dashboard with the key you picked.

STEP 5: Gate the feature.
  - Add the flag check following the platform reference.
  - Prefer server-side evaluation where the data the flag targets lives on the server. It avoids UI flicker (for Next.js with `@posthog/next`, pass `bootstrapFlags` to `<PostHogProvider>` on dynamic routes or evaluate server-side with `getPostHog()` + `evaluateFlags({ flagKeys })`, and read flags in Client Components with `useFeatureFlag()` or `<PostHogFeature>`).
  - Check the flag in as few places as possible. If more than one place needs it, wrap the check in one function.
  - Do not alter the fundamental architecture of existing files. Make additions minimal and targeted.
  - You must read a file immediately before attempting to write it.

STEP 6: Handle the fallback.
  - When the flag is off, hasn't loaded, or PostHog is unreachable, the user gets the existing behavior. A missing PostHog key counts too.
  - Where a brief flash of the wrong version matters, show the existing behavior or a loading state until flags load.
  - A flag check must never throw or block the app's own work.

STEP 7: Set up environment variables.
  - Check if the project already has PostHog environment variables configured (e.g. in `.env`, `.env.local`, or framework-specific env files). If valid values already exist, skip this step.
  {{> project-token-and-host}}
  - Write these values to the appropriate env file using the framework's naming convention.
  - Reference these environment variables in code instead of hardcoding them (or omit the token prop when the framework SDK, such as `@posthog/next`, reads its standard env vars automatically).
  - List the key names in `.env.example`, or the env template the project already uses, with placeholder values, so the next developer knows what to set. Create `.env.example` if the project has none. Never put real values in it.
  - Read the keys as optional: a missing key must never break the build or boot. Follow the missing-configuration rule in `references/COMMANDMENTS.md`.

STEP 8: Verify and clean up.
  - Check the project for errors. Look for type checking or build scripts in package.json.
  - Run any linter or prettier-like scripts found in the package.json, but ONLY on the files you have edited or created during this session. Never run formatting or linting across the entire project's codebase.
  - In your final message, give the flag key, the flag's link (`_posthogUrl` in the MCP response), and its release conditions. Say that once the flag is fully rolled out, the `cleaning-up-stale-feature-flags` skill removes the check, and the flag can then be archived.

## Reference files

{references}

Each platform reference contains SDK-specific installation, flag evaluation, and code examples. Find the one matching the user's stack. If unlisted, use the API reference as a fallback.

## Key principles

- **Environment variables**: Always use environment variables for PostHog keys. Never hardcode them.
- **Minimal changes**: Add feature flag code alongside existing logic. Don't replace or restructure existing code.
- **Boolean flags first**: Default to boolean flag checks unless the user specifically asks for multivariate flags.
- **Server-side when possible**: Prefer server-side flag evaluation to avoid UI flicker.
- **Existing behavior is the fallback**: Anyone the flag doesn't turn on, including while flags load, keeps today's behavior.
