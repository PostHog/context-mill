---
title: Get the PostHog project token and host
---

- If the PostHog project token is missing, use the project token that the tool or CLI which started this setup already gave you (for example in its output or instructions).
- If it gave you none, list the projects with the `projects-get` PostHog tool: `call projects-get {}` through the PostHog MCP server's `exec` tool, or `hog api call projects-get '{}'`. A login scoped to one project can't list projects: when `projects-get` is refused, call `project-get` without an `id` to read that project. If more than one project comes back, ask the user which project to use. Then call `project-get` the same way with that project's `id` and read its `api_token`. Before you write the token, tell the user the project's `name` and confirm it is the one this app should send to. If neither is connected and authenticated, ask the user for their PostHog project token instead.
- For the PostHog host URL: use the host that the tool or CLI which started this setup already gave you. If it gave you none, use the `api_host` field of the `project-get` response. If you still have no host from the calling tool, the `project-get` response, or existing project configuration, ask the user: "Are you on PostHog US Cloud or EU Cloud?" Do not assume US Cloud.
