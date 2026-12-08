---
title: Make sure feature flags load for the right user
---

- Check the init doesn't turn flags off. In posthog-js, `advanced_disable_flags` and `advanced_disable_feature_flags` must not be `true`.
- A flag answers for one distinct ID. Where people log in before they reach the flagged code, call `identify()` before the first flag read, such as at login before navigating. A read before it uses the anonymous ID, so the value can change at login. On a server, pass the same distinct ID the client uses, plus any person properties the flag targets.
- In a browser or app, flags arrive after init, and until then a flag reads as `undefined` (or the SDK's equivalent), not `false`. Bootstrap the flags from the server where the app renders there, or wait for them, as the "Have the value before you need it" section of `best-practices.md` describes.
