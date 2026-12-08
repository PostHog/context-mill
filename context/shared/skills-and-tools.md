---
title: Load PostHog skills and call PostHog tools, through the MCP server or the hog CLI
---

When a step names another PostHog skill or a PostHog tool, reach it the way this session reaches PostHog:

- **PostHog MCP server**: load a skill with `exec({ "command": "learn posthog:<skill>" })`. Call a tool with `exec({ "command": "call <tool> <json input>" })`, after `info <tool>` shows its input.
- **hog CLI**: load a skill with `hog skills read <skill>`. Call a tool with `hog api call <tool> '<json input>'`, after `hog api info <tool>` shows its input.
