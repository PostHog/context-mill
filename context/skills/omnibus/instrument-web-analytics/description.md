# Add PostHog web analytics

Use this skill to add PostHog web analytics to a website or web app. Use it when setting up a site, or when its web analytics numbers look wrong, to ensure pageviews, page leaves, and web vitals are captured once and correctly. If PostHog is not yet installed, this skill also covers initial SDK setup.

Supported platforms: JavaScript, the HTML snippet, Next.js, React, React Router, Remix, TanStack Start, Vue, Nuxt, SvelteKit, Astro, Angular, Docusaurus, Phoenix, Google Tag Manager, WordPress, Shopify, Webflow, and Framer.

Web analytics has no SDK of its own. Its dashboard reads the events posthog-js already sends:

- **Pageviews and page leaves** come from `$pageview` and `$pageleave` events.
- **Bounce rate** counts sessions with one pageview, no `$autocapture` event, and under 10 seconds on the page.
- **Sessions** group events by `$session_id`. A session ends after 30 minutes without activity.
- **Channels, referrers, and UTM tags** come from each session's entry referrer, UTM parameters, and ad click IDs. A redirect that changes the URL before the first event loses them.
- **Countries and devices** come from the visitor's IP address and user agent.

## Instructions

Before you edit anything, read `references/COMMANDMENTS.md`. It lists the rules every PostHog install follows: how to install the SDK, where to create the client, how to identify users, Content Security Policy and multi-platform apps, plus the rules for posthog-js.

{{> skills-and-tools}}

Follow these steps IN ORDER:

STEP 1: Analyze the codebase and detect the platform.
  - Look for dependency files (package.json, composer.json, mix.exs, Gemfile, etc.) and lockfiles (pnpm-lock.yaml, package-lock.json, yarn.lock, bun.lockb) to determine the framework and package manager.
  - Find where PostHog starts: `posthog.init(` calls, `<PostHogProvider>` / `<ClientPostHogProvider>` (with `<PostHogPageView />` in `@posthog/next`), `instrumentation-client.ts`, an HTML snippet in a layout, or a Google Tag Manager tag. Read the options it passes (including `clientOptions` for `@posthog/next`).
  - Note whether pages change by full page loads or by client-side routing, and find any code that captures `$pageview` by hand.
  - Note any cookie banner or consent management platform, and the domains the site runs on.
  - If PostHog is already installed and initialized, skip to STEP 4. If no page loads in a browser, skip to STEP 8.

STEP 2: Research integration. (Skip if PostHog is already set up.)
  2.1. Find the reference file below that matches the detected platform — it is the source of truth for SDK initialization. Read it now.
  2.2. If no reference matches, fall back to your general knowledge and web search. Use posthog.com/docs as the primary search source.

STEP 3: Install and initialize the PostHog SDK. (Skip if PostHog is already set up.)
  - Add the PostHog SDK package for the detected platform. Do not manually edit package.json — use the package manager's install command. For the HTML snippet, add it once to the layout every page renders.
  - Follow the framework reference for where and how to initialize.
  - For standalone `posthog-js`, set `defaults` to the preset the framework docs reference shows. Unified framework SDKs such as `@posthog/next` apply their own framework defaults automatically (`<PostHogProvider>` / `<ClientPostHogProvider>` with `<PostHogPageView />`).
  - For browser SDKs (`posthog-js`, `@posthog/next`), if the framework reference documents a reverse proxy for this framework (such as `postHogMiddleware({ proxy: true })` with `clientOptions={{ api_host: '/ingest' }}` in `@posthog/next`), set it up as part of this change. Otherwise, suggest one in your final message: a reverse proxy keeps ad blockers from dropping events, and the `instrument-reverse-proxy` skill sets one up (https://posthog.com/docs/advanced/proxy.md).

STEP 4: Capture each pageview once.
  - `capture_pageview: true` captures only the first page load, which is enough when every navigation loads a new page.
  - `capture_pageview: 'history_change'` also captures each pathname change, which single-page apps need. It is the default when `defaults` is `'2025-05-24'` or later.
  - In Next.js with `@posthog/next`, `<PostHogProvider>` / `<ClientPostHogProvider>` sets `capture_pageview: false` internally and relies on `<PostHogPageView />` to capture `$pageview` once per route change — keep `<PostHogPageView />` mounted and do not override `capture_pageview` or stack a second manual `$pageview` capture alongside it.
  - If the app captures `$pageview` by hand on route changes, keep one mechanism: the manual capture with `capture_pageview: false`, or `'history_change'` without it. Both together count every navigation twice. So does a server-side `$pageview` for a page that loads posthog-js.

STEP 5: Keep page leaves and autocapture on.
  - Session duration and bounce rate need page leaves. In standalone `posthog-js`, `capture_pageleave` defaults to `'if_capture_pageview'`; never set it to `false`, and if STEP 4 set `capture_pageview: false`, set `capture_pageleave: true`. In `@posthog/next`, `<PostHogPageView />` automatically enables `$pageleave` while mounted unless `clientOptions={{ capture_pageleave: false }}` is set — ensure `<PostHogPageView />` is mounted and `capture_pageleave: false` is not set.
  - Keep autocapture on. Bounce rate reads `$autocapture` events.

STEP 6: Configure web vitals.
  - Without `capture_performance`, posthog-js follows the project's web vitals autocapture setting. To turn web vitals on in code, set `capture_performance: { web_vitals: true }` (in `clientOptions` for `@posthog/next`), keeping any other keys the object already has.
  - Never set `capture_performance: false`: it also turns off the network timing session replay uses.

STEP 7: Match consent, domains, and traffic filters.
  - Follow the consent setup the site already has, as the web and consent management platform sections of `data-collection.md` describe. If it has none, describe the options in your final message instead of adding one.
  - When you set `cookieless_mode`, tell the user to turn on **Enable cookieless tracking** in the project's web analytics settings. Without it, PostHog discards cookieless events. With `cookieless_mode: 'always'`, don't identify users.
  - Leave `cross_subdomain_cookie` on, so subdomains share visitors and sessions. A site across separate root domains needs cross-domain tracking (https://posthog.com/tutorials/cross-domain-tracking).
  - Leave `opt_out_useragent_filter` off, so known bots stay out of the numbers. Add a user agent to block, such as an uptime monitor, to `custom_blocked_useragents`.
  - If `api_host` is still a PostHog host, suggest a reverse proxy in your final message, as STEP 3 describes.

STEP 8: Send server-side pageviews. (Only when no page loads posthog-js.)
  - Capture a `$pageview` event for each page request with the server SDK, with `$current_url` set to the full URL, including the query string. The pageview section for the server SDK in `capture-events.md` shows the call.
  - Set `$session_id` as `sessions.md` describes, and pass the visitor's referrer as `$referrer`. For countries, pass the visitor's IP address as `$ip` and turn on the SDK's GeoIP option: server SDKs such as Python's turn it off by default.

STEP 9: Set up environment variables.
  - Check if the project already has PostHog environment variables configured (e.g. in `.env`, `.env.local`, or framework-specific env files). If valid values already exist, skip this step.
  {{> project-token-and-host}}
  - Write these values to the appropriate env file using the framework's naming convention.
  - Reference these environment variables in code instead of hardcoding them (or omit the token prop when the framework SDK, such as `@posthog/next`, reads its standard env vars automatically).
  - List the key names in `.env.example`, or the env template the project already uses, with placeholder values, so the next developer knows what to set. Create `.env.example` if the project has none. Never put real values in it.
  - Read the keys as optional: a missing key must never break the build or boot. Follow the missing-configuration rule in `references/COMMANDMENTS.md`.

STEP 10: Verify and clean up.
  - Check the project for errors. Look for type checking or build scripts in package.json.
  - Run any linter or prettier-like scripts found in the package.json, but ONLY on the files you have edited or created during this session. Never run formatting or linting across the entire project's codebase.
  - In your final message, list the project settings the user should check:
    - authorized URLs, which should hold only domains the user owns (`authorized-urls.md`)
    - a **Filter out internal and test users** filter, such as **Host** doesn't contain `localhost`, then **Filter test accounts** in web analytics (`test-accounts.md`)
    - web vitals autocapture, and the GeoIP transformation for the world map

## Reference files

{references}

Each platform reference contains SDK installation and initialization for one platform. Find the one matching the user's stack. When numbers look wrong, start with `troubleshooting.md`. `config.md` documents every posthog-js option this skill names, and `web-vitals.md` the web vitals keys.

## Key principles

- **Environment variables**: Always use environment variables for PostHog keys. Never hardcode them.
- **Minimal changes**: Change only the PostHog initialization and pageview capture. Don't restructure existing code.
- **One pageview per page**: Never stack two ways of capturing pageviews.
- **Consent is the user's call**: Never add, remove, or loosen consent handling on your own.
