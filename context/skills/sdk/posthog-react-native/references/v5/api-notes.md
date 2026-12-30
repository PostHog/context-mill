---
title: posthog-react-native 5.x API notes
description: Which APIs 5.x has, and the 4.x shapes it removed, for projects on the default major
---

# posthog-react-native 5.x API notes

Every 5.x release has these APIs, so no fallback applies:

- **Setup.** `PostHogProvider` takes `projectToken`. A leftover `apiKey` prop disables the client.
- **Identify.** `identify(distinctId, properties)` needs a distinct ID. Set person properties without one through `setPersonProperties(properties)`.
- **Flag reads.** `getFeatureFlagResult(key)` returns `{ key, enabled, variant, payload }`, or `undefined` when the flag has no value. `getAllFeatureFlags()` returns `undefined` until flags load. Skip the `$feature_flag_called` event per call with `{ sendFeatureFlagEvent: false }`.
- **Flag hooks.** `useFeatureFlagEnabled`, `useFeatureFlagVariantKey`, `useFeatureFlagPayload`, `useFeatureFlagResult`, and `useActiveFeatureFlags`.
- **Flag callbacks.** `onFeatureFlags` callbacks and `reloadFeatureFlagsAsync()` get `{ flags, variants, errorsLoading }`.
- **Native features.** Session replay, native crash capture, and push notifications need `@posthog/react-native-plugin` `^3.0.0` on iOS and Android, which needs React Native 0.75+, Xcode 26+, and iOS 15+.
- **AI events.** `captureAi()` sends `$ai_*` events to PostHog's AI endpoint.
- **Event options.** `capture()`, `screen()`, `identify()`, `captureException()`, and the other event methods take per-event options, like `{ options: { process_person_profile: false } }`.

5.0.0 removed these 4.x APIs, so don't copy them from older code or examples:

| 4.x | 5.x |
|---|---|
| `PostHogProvider` `apiKey` prop | `projectToken` |
| `getFeatureFlagPayload(key)` | `getFeatureFlagResult(key, { sendFeatureFlagEvent: false })?.payload` |
| `getFeatureFlags()`, `getFeatureFlagPayloads()`, `getFeatureFlagsAndPayloads()` | `getAllFeatureFlags()` |
| `onFeatureFlag(key, cb)` | `onFeatureFlags()`, then `getFeatureFlagResult(key)` |
| `overrideFeatureFlag()` | `updateFlags()` with `disableRemoteFeatureFlags: true` |
| `useFeatureFlag(key)` | `useFeatureFlagVariantKey(key)` or `useFeatureFlagEnabled(key)` |
| `useFeatureFlags()` | `useActiveFeatureFlags()` |
| `useFeatureFlagWithPayload(key)` | `useFeatureFlagResult(key)` or `useFeatureFlagPayload(key)` |
| `{ sendEvent: false }` | `{ sendFeatureFlagEvent: false }` |
| `posthog-react-native-session-replay` | `@posthog/react-native-plugin` `^3.0.0` |
| `useNavigationTracker(options, navigationRef, client)`, `autocapture.navigationRef` | `useNavigationTracker(options, client)` |
| `sessionReplayConfig.iOSdebouncerDelayMs`, `androidDebouncerDelayMs` | `sessionReplayConfig.throttleDelayMs` |
| `evaluationEnvironments` | `evaluationContexts` |
