---
title: Choosing who resolves audit checks
---

**Run the tasks below** the first of these ways that fits your tools, and continue once every check here is resolved:

- **`dispatch_agent` with a `checks` parameter:** make one call per task, all in a single message, with the task's `prompt` and its check ids in `checks`. A subagent sees only its prompt, so add any result from an earlier step that the prompt uses. Do every task that queries PostHog yourself, even when that is an optional pass in its `prompt`. If a call fails, resolve any of its checks still pending yourself.
- **`Agent`, whose subagents can call `audit_resolve_checks`:** make one call per task, all in a single message, and wait for all of them.
- **Anything else, such as a `dispatch_agent` without `checks`:** do every task yourself.

To do a task yourself, follow its `prompt`, then resolve its check with your own `audit_resolve_checks` call. Where the prompt says to return, go on to the next task.
