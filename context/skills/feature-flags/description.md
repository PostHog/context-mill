# PostHog feature flags for {display_name}

This skill helps you add PostHog feature flags to {display_name} applications.

## Reference files

{references}

Consult the documentation for API details and framework-specific patterns.

## Key principles

- **Environment variables**: Always use environment variables for PostHog keys. Never hardcode them.
- **Minimal changes**: Add feature flag code alongside existing logic. Don't replace or restructure existing code.
- **Boolean flags first**: Default to boolean flag checks unless the user specifically asks for multivariate flags.
- **Server-side when possible**: Prefer server-side flag evaluation to avoid UI flicker.

## PostHog tools

Check whether this session reaches PostHog through the PostHog MCP server or the hog CLI. If it does, look for tools related to feature flag management (creating, listing, updating, deleting flags) with `search feature-flag` on the MCP server, or `hog api search feature-flag`. Use these tools to manage flags directly in PostHog rather than requiring the user to do it manually in the dashboard.

## Framework guidelines

{commandments}
