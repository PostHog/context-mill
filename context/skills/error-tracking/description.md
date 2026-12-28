# PostHog error tracking for {display_name}

This skill helps you add PostHog error tracking to {display_name} applications.

## Reference files

{references}

Consult the documentation for API details and framework-specific patterns.

## Key principles

- **Environment variables**: Always use environment variables for PostHog keys and host URLs. Never hardcode them.
- **Minimal changes**: Add error tracking alongside existing error handling. Don't replace or restructure existing error handling code.
- **Autocapture first**: Enable exception autocapture in the SDK initialization before adding manual captures.
- **Source maps**: Upload source maps with hog, PostHog's CLI, so stack traces resolve to original source code, not minified bundles. `posthog.json` names the host and project for the upload, and CI on GitHub Actions, GitLab.com or Depot CI logs in with its OIDC token after `hog ci setup`.
- **Manual capture for boundaries**: Use `captureException()` at error boundaries and catch blocks for errors that don't propagate to the global handler.

## Framework guidelines

{commandments}
