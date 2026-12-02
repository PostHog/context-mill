# Set up PostHog web analytics

Use this skill to set up PostHog web analytics for a website or web app. Web analytics is a ready-made dashboard of visitors, pageviews, sessions, session duration, bounce rate, top paths, channels, referrers, UTM tags, countries, and devices. It has no SDK of its own: it reads the events posthog-js already sends. So the work is to get posthog-js onto the site, then check that the options which feed those numbers are right. If posthog-js is not installed yet, this skill also covers the initial install.

Supported platforms: plain JavaScript and the HTML snippet, Next.js, React, React Router, Remix, TanStack Start, Vue, Nuxt, SvelteKit, Astro, Angular, Docusaurus, Phoenix, Google Tag Manager, WordPress, Shopify, Webflow, and Framer. A project with no browser surface can still send server-side pageviews (STEP 9).

## How web analytics gets its numbers

Read this before you change anything. Each number on the dashboard comes from a specific event or property, and most setup mistakes break one of them.

- **Pageviews** come from `$pageview` events. posthog-js captures them automatically, as the `capture_pageview` option decides.
- **Page leaves** come from `$pageleave` events, which posthog-js captures when a visitor leaves a page, as the `capture_pageleave` option decides. Session duration and bounce rate depend on them.
- **Bounce rate** counts sessions with one pageview, no `$autocapture` event, and less than 10 seconds on the page. It needs `$pageleave` and `$autocapture` events, so autocapture must stay on. The 10-second threshold is a project setting.
- **Sessions** group events by the `$session_id` posthog-js keeps in browser storage. A session ends after 30 minutes without activity, set by `session_idle_timeout_seconds`.
- **Channels, referrers, and UTM tags** are worked out when events are ingested, from each session's entry referrer (`document.referrer`), its UTM parameters, and ad click IDs such as `gclid`. If the app changes the URL before the first event is captured, for example a redirect that drops the query string, that attribution is lost.
- **Devices, browsers, and countries** come from the visitor's user agent and IP address. The world map also needs the GeoIP transformation turned on in the project's data pipelines.
- **Web vitals** come from `$web_vitals` events, as `capture_performance` and the project's web vitals autocapture setting decide.
- **Bots**: posthog-js drops events from known bots and crawlers in the browser. Most crawlers and AI agents never run JavaScript, so they never send a pageview at all.

## Instructions

Before you edit anything, read `references/COMMANDMENTS.md`. It lists the rules every PostHog install follows: how to install the SDK, where to create the client, Content Security Policy, plus the rules for posthog-js.

Follow these steps IN ORDER:

STEP 1: Analyze the codebase and find the existing setup.
  - Look for dependency files and lockfiles (package.json, pnpm-lock.yaml, package-lock.json, yarn.lock, bun.lockb, composer.json, mix.exs, Gemfile) to find the framework and the package manager.
  - Find every place PostHog starts in the browser: `posthog.init(` calls, `PostHogProvider`, `instrumentation-client.ts` in Next.js, an HTML snippet in a layout or template, or a Google Tag Manager tag. Read the init options each one passes.
  - Note how the app routes pages. Full page loads (server-rendered pages, static sites, classic multi-page apps) differ from client-side routing (React Router, the Next.js App Router, Vue Router, SvelteKit, Angular, TanStack Router).
  - Look for code that already captures pageviews by hand, such as `posthog.capture('$pageview')` in a router listener or a `PostHogPageView` component.
  - Look for a cookie banner or consent management platform, a reverse proxy (an `api_host` that is not a PostHog host), and the domains and subdomains the site runs on.
  - If posthog-js is already initialized, skip to STEP 4.
  - If the project has no pages that a browser renders, such as an API or a backend whose pages are served by another app, go to STEP 9.

STEP 2: Research the install. (Skip if posthog-js is already set up.)
  2.1. Find the reference file below that matches the detected platform. It is the source of truth for installing posthog-js and where to initialize it. Read it now.
  2.2. For a site with no build step, use the HTML snippet reference. For plain JavaScript with a bundler, use the JavaScript reference.
  2.3. If no reference matches, use `installation.md` and `config.md`, then posthog.com/docs as the primary search source.

STEP 3: Install and initialize posthog-js. (Skip if posthog-js is already set up.)
  - Install the package with the package manager's add command. Do not edit package.json by hand. For the HTML snippet, add it to the shared layout or template that every page renders, once.
  - Initialize PostHog once, in the browser entry point the reference names. Never initialize it in server code.
  - Set `defaults` to the date the platform reference shows. The example projects can show an older one.

STEP 4: Capture each pageview exactly once.
  - `capture_pageview: true` captures only the first page load. On a site where every navigation is a full page load, that is all you need.
  - `capture_pageview: 'history_change'` captures the first page load and each pathname change through the browser History API. Single-page apps need it. It is the default when `defaults` is `'2025-05-24'` or later, so an init with a recent `defaults` and no `capture_pageview` already captures route changes.
  - If the app already captures `$pageview` by hand on route changes, keep one mechanism, never both. Either keep the manual capture and set `capture_pageview: false`, or remove the manual capture and use `'history_change'`. Both together count every navigation twice.
  - Don't also capture `$pageview` from server code for pages that load posthog-js. That counts them twice too.
  - Keep posthog-js initializing on page load, before any redirect or `history.replaceState` that changes the URL, so the first pageview carries the entry referrer and UTM parameters.

STEP 5: Keep page leaves on.
  - `capture_pageleave` defaults to `'if_capture_pageview'`: page leaves are captured only while automatic pageviews are on. Leave it at the default, or `true`. Never set it to `false`.
  - If you set `capture_pageview: false` in STEP 4 to keep manual pageviews, also set `capture_pageleave: true`. Otherwise page leaves stop, and bounce rate and session duration go wrong.
  - Keep autocapture on. Bounce rate reads `$autocapture` events.

STEP 6: Configure web vitals.
  - When `capture_performance` is not set, posthog-js follows the project's web vitals autocapture setting, under the project's autocapture settings.
  - To turn web vitals on in code, set `capture_performance: { web_vitals: true }`. If the init already passes a `capture_performance` object, add the `web_vitals` key and keep its other keys.
  - Never set `capture_performance: false`: it turns off both web vitals and the network timing session replay uses.
  - `web_vitals_allowed_metrics` inside `capture_performance` limits which of `LCP`, `CLS`, `FCP`, and `INP` are captured. Set it only if the user asks.

STEP 7: Match the site's consent and cookie setup.
  - Never change what the site does about consent on your own. Follow the setup it already has, and if it has none, describe the options in your final message instead of adding one.
  - If the site has a cookie banner or consent management platform, connect it to PostHog as `data-collection.md` describes. One way is `opt_out_capturing_by_default: true`, then `posthog.opt_in_capturing()` when the visitor accepts and `posthog.opt_out_capturing()` when they decline.
  - `cookieless_mode: 'on_reject'` stores nothing in the browser until the visitor answers, and still counts visitors who decline, with a privacy-preserving hash calculated on PostHog's servers. `cookieless_mode: 'always'` never stores PostHog data in the browser and needs no banner for PostHog.
  - Cookieless mode also needs **Enable cookieless tracking** turned on in the project's web analytics settings. Without it, PostHog discards cookieless events. Tell the user to turn it on whenever you set `cookieless_mode`.
  - With `cookieless_mode: 'always'`, don't identify users. A persistent distinct ID undoes the privacy benefit. `person_profiles: 'never'` turns `identify()` calls into no-ops.

STEP 8: Check domains, traffic quality, and blockers.
  - **Subdomains**: `cross_subdomain_cookie` defaults to `true`, so `www.example.com` and `app.example.com` share one visitor and one session. Leave it on unless the user wants them apart.
  - **Separate domains**: browser storage doesn't cross root domains, such as `example.com` and `example-app.com`. A visit that crosses them shows up as a new visitor and a self-referral unless the distinct ID and session ID are passed across, as https://posthog.com/tutorials/cross-domain-tracking describes. Mention it to the user if the site spans root domains. A marketing site and an app should send to the same PostHog project.
  - **Authorized URLs**: the toolbar, heatmaps, and some web analytics filters need the site's domains in the project's authorized URLs. They are a security boundary, so only domains the user owns belong there. Ask the user to confirm each domain before you add one, or tell them to add it in the project settings.
  - **Internal and test traffic**: PostHog counts your team's visits like anyone else's until the project knows who is internal. Tell the user to add a filter under **Filter out internal and test users** in the project settings, for example **Host** doesn't contain `localhost`, then turn on **Filter test accounts** in web analytics. `posthog.setInternalOrTestUser()` marks the browser that calls it. With `defaults` of `'2026-01-30'` or later, posthog-js marks visits on `localhost` and `127.0.0.1` this way on its own. Don't stop PostHog from loading in development unless the user asks.
  - **Bots**: leave `opt_out_useragent_filter` off, so known bots stay out of the numbers. To block one more user agent, such as the site's own uptime monitor, add it to `custom_blocked_useragents`. To measure crawlers and AI agents that don't run JavaScript, the server or CDN can forward its access logs as `$http_log` events, as `sending-http-logs.md` describes. Add that only if the user asks.
  - **Ad blockers**: many visitors block requests to PostHog's domains, which makes every web analytics number lower than the real traffic. If `api_host` is still a PostHog host, tell the user in your final message that a reverse proxy sends these requests through the site's own domain, and that the `instrument-reverse-proxy` skill sets one up (https://posthog.com/docs/advanced/proxy.md). Don't set one up unless they ask.

STEP 9: Send server-side pageviews. (Only when no page loads posthog-js.)
  - Prefer posthog-js wherever a browser renders the pages. Server-side pageviews carry no page leaves, so bounce rate and session duration are less accurate.
  - Use the project's server SDK and capture a `$pageview` event for each page request, with `$current_url` set to the full URL, including the query string, so UTM tags still count. `capture-events.md` shows the call for each server SDK.
  - Server SDKs don't send `$session_id`. To group server pageviews into sessions, set `$session_id` as `sessions.md` describes.
  - Pass the visitor's referrer as `$referrer`. For countries, pass the visitor's IP address as `$ip` and turn GeoIP on for these events: server SDKs such as Python's disable GeoIP by default. Check the SDK's reference on posthog.com/docs/libraries for its option. `sending-http-logs.md` lists the request properties web analytics reads.
  - Use the visitor's distinct ID when they are logged in. For signed-out visitors, follow the server identity rule in `references/COMMANDMENTS.md`.

STEP 10: Set up environment variables.
  - Check if the project already has PostHog environment variables configured (e.g. in `.env`, `.env.local`, or framework-specific env files). If valid values already exist, skip this step.
  {{> project-token-and-host}}
  - Write these values to the appropriate env file using the framework's naming convention. Browser code needs the framework's public prefix, such as `NEXT_PUBLIC_` or `VITE_`.
  - Reference these environment variables in code instead of hardcoding them. The HTML snippet on a site with no build step is the exception: it carries the project token inline, which is safe because the token is public.
  - List the key names in `.env.example`, or the env template the project already uses, with placeholder values, so the next developer knows what to set. Create `.env.example` if the project has none. Never put real values in it.
  - Read the keys as optional: a missing key must never break the build or boot. Follow the missing-configuration rule in `references/COMMANDMENTS.md`.

STEP 11: Verify and report.
  - Check the project for errors. Look for type checking or build scripts in package.json and run them.
  - Run any linter or formatter the project uses, but only on the files you changed. Never run it across the whole codebase.
  - In your final message, tell the user:
    - how pageviews are captured now (on page load, on history changes, or by hand) and that page leaves are on
    - whether web vitals are on, and from code or the project setting
    - which project settings to check: authorized URLs, the internal and test users filter, **Enable cookieless tracking** if you set `cookieless_mode`, web vitals autocapture, and the GeoIP transformation for the world map
    - the reverse proxy suggestion from STEP 8, when it applies
    - that the dashboard is at the **Web analytics** page in PostHog, `/web` on their PostHog host, once events arrive

## Reference files

{references}

`installation.md` lists every platform. The platform references are the source of truth for installing and initializing posthog-js. `config.md` is the reference for every posthog-js option named above. `data-collection.md` covers consent and cookieless mode, `sessions.md` covers sessions and server-side session IDs, and `dashboard.md` explains how each dashboard number is calculated.

## Key principles

- **One pageview per page**: Pick one way to capture pageviews and never stack two. Double counting is the most common web analytics bug.
- **Page leaves and autocapture stay on**: Bounce rate and session duration depend on them.
- **Use only documented options**: Every option in this skill is in `config.md`, or in `web-vitals.md` for the web vitals keys. Don't invent option names or values.
- **Consent is the user's call**: Follow the consent setup the site has. Never add, remove, or loosen it on your own.
- **Environment variables**: Always use environment variables for PostHog keys. Never hardcode them, except in the HTML snippet on a site with no build step.
- **Minimal changes**: Change only the PostHog init and the code that captures pageviews. Don't restructure the app.
