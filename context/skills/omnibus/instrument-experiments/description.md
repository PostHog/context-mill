# Add a PostHog experiment

Use this skill to test new or changed functionality against the current version with a PostHog experiment (A/B test). Use it when the user wants to measure which version wins. If PostHog is not yet installed, this skill also covers initial SDK setup. Supports any platform or language.

Supported platforms: React, Next.js, React Router, Remix, Vue, Nuxt, Svelte, Angular, Astro, Web (JavaScript), React Native, Node.js, Python, Django, PHP, Laravel, Ruby, Ruby on Rails, Go, Rust, .NET, Android, iOS, Flutter, and Kotlin Multiplatform.

An experiment runs on a multivariate feature flag. Reading the flag's value makes the SDK send the exposure, a `$feature_flag_called` event, and only metric events after it count.

## Instructions

Before you edit anything, read `references/COMMANDMENTS.md`. It lists the rules every PostHog install follows: how to install the SDK, where to create the client, how to identify users, Content Security Policy and multi-platform apps, plus the rules for this framework.

{{> skills-and-tools}}

Follow these steps IN ORDER. STEPS 1 to 4 make sure the install is right, STEP 5 creates the experiment in PostHog, and STEPS 6 to 8 use it in code.

STEP 1: Analyze the codebase and detect the platform.
  - Look for dependency files (package.json, pubspec.yaml, Podfile, Package.swift, requirements.txt, go.mod, Gemfile, composer.json, etc.) and lockfiles to determine the language, framework, and package manager.
  - Find the code that renders or serves the change under test, and whether it runs on a server or in the browser or app.
  - Find where the outcome the experiment should move happens, such as a signup or a checkout.
  - Check for existing PostHog setup (SDK initialization, env vars, etc.). If PostHog is already installed and initialized, skip to STEP 3.

STEP 2: Install and initialize the PostHog SDK. (Skip if PostHog is already set up.)
  - Find the reference file below that matches the detected platform — it is the source of truth for SDK initialization and reading a variant. Read it now. If no reference matches, fall back to your general knowledge and web search. Use posthog.com/docs as the primary search source.
  - Add the PostHog SDK package for the detected platform. Do not manually edit package.json — use the package manager's install command.
  - If the project keeps more than one lockfile for the same manifest, such as a second Gemfile lock for another bundle, update each one.
  - Follow the framework reference for where and how to initialize.
  - For standalone `posthog-js`, set `defaults` to the preset the framework docs reference shows (the example projects can show an older preset). Unified framework SDKs such as `@posthog/next` apply their own framework defaults automatically (`<PostHogProvider>` / `<ClientPostHogProvider>` with `<PostHogPageView />`).
  - For browser SDKs (`posthog-js`, `@posthog/next`), if the framework reference documents a reverse proxy for this framework (such as `postHogMiddleware({ proxy: true })` with `clientOptions={{ api_host: '/ingest' }}` in `@posthog/next`), set it up as part of this change. Otherwise, suggest one in your final message: a reverse proxy keeps ad blockers from dropping events, and the `instrument-reverse-proxy` skill sets one up (https://posthog.com/docs/advanced/proxy.md).

STEP 3: Make sure flags load for the right user.
  {{> flags-load-for-the-right-user}}

STEP 4: Make sure the metric events are captured.
  - Work out what the change should move and the event that marks it, such as `checkout_completed`, from the request and the code.
  - Find where the code captures that event. If it doesn't, add a `capture` call where the outcome happens, named the way the project names its other events.
  - Capture it for the same distinct ID that reads the flag. Metric events need no variant property: PostHog attributes them through the person's exposure.

STEP 5: Create the experiment in PostHog.
  - Load the `creating-experiments` skill and follow it. It covers the hypothesis, the flag key and variants, rollout, exposure, metrics, and running time.
  - Give it what STEPS 1 to 4 found: the surface under test, where the flag will be read, whether people log in before they reach it, and the metric event. An event you added in STEP 4 isn't in PostHog until the code ships, so say so instead of picking another event.
  - If the flag has to be read before the person sees the change, such as on another page or before a redirect, say so too: the experiment then needs a custom exposure event, as the "Custom exposure events" section of `exposures.md` describes.
  - If no PostHog MCP server is available, instruct the user to create the experiment in the PostHog dashboard, with the flag key and variant keys you chose.

STEP 6: Branch on each variant where the person sees the change.
  - Read the variant with `getFeatureFlag()` or its framework equivalent — such as `useFeatureFlag()` / `<PostHogFeature>` in Next.js with `@posthog/next` (or `bootstrapFlags` / `getPostHog()` + `evaluateFlags({ flagKeys })` on the server), `useFeatureFlagVariantKey()` in standalone React, and on a server from the `evaluateFlags` result — as the platform reference shows. `getAllFlags()` and payload-only accessors don't send an exposure. Don't capture `$feature_flag_called` yourself.
  - Read the flag in the code that renders or serves the change, at the moment the person reaches it. Reads elsewhere, such as at app start or in a shared layout, dilute the results. If more than one place needs the variant, wrap the read in one function.
  - Compare against the exact variant keys the experiment returned. `control` keeps the current behavior, and so does anyone without a variant: outside the experiment, before flags load, or with an unknown value.
  - Do not alter the fundamental architecture of existing files. Make additions minimal and targeted.
  - You must read a file immediately before attempting to write it.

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
  - In your final message, give the experiment's link, its flag key and variants, where the code reads the flag, and where it captures the metric event. Once the experiment ends, the `managing-experiment-lifecycle` skill ships the winning variant, and the `cleaning-up-stale-feature-flags` skill removes the flag code.

## Reference files

{references}

Each platform reference contains SDK installation and how to read a variant for one platform. Find the one matching the user's stack.

## Key principles

- **Environment variables**: Always use environment variables for PostHog keys. Never hardcode them.
- **Minimal changes**: Add the variant branches alongside existing logic. Don't replace or restructure existing code.
- **Expose where the change is seen**: Read the flag only where the person meets the change.
- **Control is the fallback**: Anyone without a variant keeps today's behavior.
- **Draft first**: Never launch an experiment the user hasn't asked to launch.
