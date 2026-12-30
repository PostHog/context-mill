---
title: Resolving audit checks without subagents
---

**Choose how to run the tasks first.** Dispatch subagents only if you have an `Agent` tool and its subagents can call `audit_resolve_checks`. Otherwise, such as when your only subagent tool is the read-only `dispatch_agent`, do every task yourself that this step would dispatch: follow its `prompt`, then resolve its check with your own `audit_resolve_checks` call. Where a prompt says to return, go on to the next task.
