# Add PostHog surveys

Use this skill to ask users questions inside an app or website with a PostHog survey. Use it when the user wants an NPS, CSAT, or feedback survey, a feedback button, or a survey form built into their own UI. If PostHog is not yet installed, this skill also covers initial SDK setup.

Supported platforms: JavaScript, the HTML snippet, React, Next.js, React Router, Remix, Vue, Nuxt, Svelte, Angular, Astro, Webflow, Framer, Bubble, React Native, iOS, Android, and Flutter.

## Instructions

Before you edit anything, read `references/COMMANDMENTS.md`. It lists the rules every PostHog install follows: how to install the SDK, where to create the client, how to identify users, Content Security Policy and multi-platform apps, plus the rules for this framework.

{{> skills-and-tools}}

Follow these steps IN ORDER. STEPS 1 to 3 make sure the install is right, STEP 4 creates the survey in PostHog, and STEPS 5 to 7 use it in code.

STEP 1: Analyze the codebase and detect the platform.
  - Look for dependency files (package.json, pubspec.yaml, Podfile, Package.swift, build.gradle, etc.) and lockfiles to determine the framework and package manager.
  - Find where PostHog starts: `posthog.init(` calls, `<PostHogProvider>` / `<ClientPostHogProvider>`, an HTML snippet in a layout, or the mobile SDK's setup. Read the options it passes (including `clientOptions` for `@posthog/next`).
  - Note whether the app identifies users, and whether it sends a Content-Security-Policy.
  - If the user only wants a hosted form, skip to STEP 4: it needs no SDK. If PostHog is already installed and initialized, skip to STEP 3.

STEP 2: Install and initialize the PostHog SDK. (Skip if PostHog is already set up.)
  - Find the reference file below that matches the detected platform — it is the source of truth for SDK initialization and the surveys setup for that platform. Read it now. If no reference matches, fall back to your general knowledge and web search. Use posthog.com/docs as the primary search source.
  - Add the PostHog SDK package for the detected platform. Do not manually edit package.json — use the package manager's install command. For the HTML snippet, add it once to the layout every page renders.
  - If the project keeps more than one lockfile for the same manifest, such as a second Gemfile lock for another bundle, update each one.
  - Follow the framework reference for where and how to initialize.
  - For standalone `posthog-js`, set `defaults` to the preset the framework docs reference shows (the example projects can show an older preset). Unified framework SDKs such as `@posthog/next` apply their own framework defaults automatically (`<PostHogProvider>` / `<ClientPostHogProvider>` with `<PostHogPageView />`).
  - For browser SDKs (`posthog-js`, `@posthog/next`), if the framework reference documents a reverse proxy for this framework (such as `postHogMiddleware({ proxy: true })` with `clientOptions={{ api_host: '/ingest' }}` in `@posthog/next`), set it up as part of this change. Otherwise, suggest one in your final message: a reverse proxy keeps ad blockers from dropping events, and the `instrument-reverse-proxy` skill sets one up (https://posthog.com/docs/advanced/proxy.md).

STEP 3: Make sure the app and the project can show surveys.
  - `posthog-js` (including via `@posthog/next`'s `<PostHogProvider>` / `<ClientPostHogProvider>`) shows surveys by default. Check the init options (or `clientOptions`) set none of these to `true`, and ask the user before changing one:
    - `disable_surveys` turns surveys off.
    - `disable_surveys_automatic_display` stops popover and widget surveys from showing.
    - `advanced_disable_flags` and `advanced_disable_feature_flags` stop surveys too, since survey targeting runs on flags. An app that needs flags off can set `advanced_only_evaluate_survey_feature_flags: true` instead.
    - `disable_external_dependency_loading` stops posthog-js from loading `surveys.js`.
  - On mobile, surveys need setup of their own: `surveys = true` in the iOS and Android config, the `posthog-android-surveys-compose` module on Android, and `PostHogSurveyProvider` inside `PostHogProvider` in React Native. Follow the platform reference.
  - If the app sends a Content-Security-Policy, it must also allow `surveys.js`, which posthog-js loads from the PostHog assets host or the reverse proxy, as `content-security-policy.md` describes.
  - Every survey except a hosted form needs surveys turned on for the project. If the PostHog MCP server is connected, read `surveys_opt_in` with `project-get`. If it isn't `true`, ask the user, then set it with `project-settings-update`. Otherwise, tell the user to turn surveys on in the project's survey settings.
  - A survey that targets person properties or cohorts needs identified users. If the app doesn't identify them, add `identify()` as `references/COMMANDMENTS.md` describes.

STEP 4: Create the survey in PostHog.
  - Load the `creating-surveys` skill and follow it. It covers the survey type, questions, audience, and launch.
  - Give it what STEPS 1 to 3 found: the platform, the events the app captures that could trigger the survey, and whether users are identified.
  - If no PostHog MCP server is available, instruct the user to create the survey in the PostHog dashboard.

STEP 5: Add the code the survey's type needs.
  - **`popover`**: the SDK draws it. Add no rendering code. If the survey triggers on an event, make sure the browser or app SDK captures that event at the right moment, and add a `capture` call if it doesn't. Events sent from a server don't trigger surveys.
  - **`widget`**: a feedback button the SDK draws, on the web only. Add no rendering code. For a widget that opens from the app's own button, give that button the CSS selector the survey uses, such as an `id`.
  - **`external_survey`**: a hosted form. Add no code, and give the user the form's public link.
  - **`api`**: the app renders the questions itself. Load the `implementing-api-surveys` skill and follow it. It builds the survey from the app's own components, captures the events PostHog expects, and checks the first response.
  - Do not alter the fundamental architecture of existing files. Make additions minimal and targeted.
  - You must read a file immediately before attempting to write it.

STEP 6: Set up environment variables.
  - Check if the project already has PostHog environment variables configured (e.g. in `.env`, `.env.local`, or framework-specific env files). If valid values already exist, skip this step.
  {{> project-token-and-host}}
  - Write these values to the appropriate env file using the framework's naming convention.
  - Reference these environment variables in code instead of hardcoding them (or omit the token prop when the framework SDK, such as `@posthog/next`, reads its standard env vars automatically).
  - List the key names in `.env.example`, or the env template the project already uses, with placeholder values, so the next developer knows what to set. Create `.env.example` if the project has none. Never put real values in it.
  - Read the keys as optional: a missing key must never break the build or boot. Follow the missing-configuration rule in `references/COMMANDMENTS.md`.

STEP 7: Verify and clean up.
  - Check the project for errors. Look for type checking or build scripts in package.json.
  - Run any linter or prettier-like scripts found in the package.json, but ONLY on the files you have edited or created during this session. Never run formatting or linting across the entire project's codebase.
  - In your final message, give the survey's link in PostHog, its type, whether it is a draft or launched, and the code you changed. If a launched survey doesn't show, the `debugging-surveys` skill finds out why.

## Reference files

{references}

Each platform reference contains SDK installation and the surveys setup for one platform. Find the one matching the user's stack. `sdk-feature-support.md` lists which survey features each SDK supports.

## Key principles

- **Environment variables**: Always use environment variables for PostHog keys. Never hardcode them.
- **Minimal changes**: Change only the PostHog setup and what the survey's type needs. Don't restructure existing code.
- **The SDK draws popovers and widgets**: Never build UI for a survey the SDK already renders.
- **Draft first**: Never launch a survey the user hasn't asked to launch.
