# PostHog integration for {display_name}

This skill helps you add PostHog analytics to {display_name} applications.

## Workflow

Follow these steps in order to complete the integration:

{workflow}

## Reference files

{references}

The example project shows the target implementation pattern. Consult the documentation for API details.

## Key principles

- **Environment variables**: Always use environment variables for PostHog keys. Never hardcode them.
- **Minimal changes**: Add PostHog code alongside existing integrations. Don't replace or restructure existing code.
- **Match the example**: Your implementation should follow the example project's patterns as closely as possible.

## Framework guidelines

{commandments}

## Identifying users

Identify users during login and signup events. Refer to the example code and documentation for the correct identify pattern for this framework. If both frontend and backend code exist, pass the client-side session and distinct ID using `X-POSTHOG-DISTINCT-ID` and `X-POSTHOG-SESSION-ID` headers to maintain correlation (unified framework SDKs such as `@posthog/next` propagate same-origin tracing headers and cookie identity automatically when using `<PostHogProvider>`, `postHogMiddleware`, and `createPostHog()` / `getPostHog()`).

## Error tracking

Add PostHog error tracking to relevant files, particularly around critical user flows and API boundaries.
