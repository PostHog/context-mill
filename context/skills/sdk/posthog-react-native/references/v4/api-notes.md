---
title: posthog-react-native 4.x API notes
description: Which posthog-react-native 4.x version adds each API, the fallback below it, and the 5.x shapes not to copy
---

# posthog-react-native 4.x API notes

Keep the existing `posthog-react-native` range in `package.json`. Never run a bare `npm install posthog-react-native` or `npx expo install posthog-react-native`, since either moves the app to 5.x. On iOS and Android, 5.x needs `@posthog/react-native-plugin` 3.x, which needs React Native 0.75+, Xcode 26+, and iOS 15+.

## APIs added inside 4.x

Take the installed version from the lockfile first. When it's below an API's minimum, use the fallback.

| API | Minimum | Below the minimum |
|---|---|---|
| `errorTracking: { autocapture: { uncaughtExceptions, unhandledRejections, console } }` | 4.9.0 | Call `posthog.captureException(error)` in the app's error handlers |
| `evaluationContexts` | 4.21.0 | `evaluationEnvironments` from 4.10.0, else leave it out |
| `before_send` | 4.22.0 | Don't add it, and report the minimum |
| `personProfiles` | 4.24.0 | Leave it out |
| `setPersonProperties()` | 4.29.0 | Pass person properties to `identify(distinctId, properties)` |
| `getFeatureFlagResult()`, which takes a per-call `{ sendEvent: false }` | 4.32.0 | `getFeatureFlag()` and `getFeatureFlagPayload()` |
| `useFeatureFlagResult()` | 4.33.0 | `useFeatureFlagWithPayload(key)`, which returns a `[value, payload]` tuple |
| `PostHogErrorBoundary` | 4.34.0 | Your own error boundary that calls `captureException()` in `componentDidCatch` |
| `startSessionRecording()`, `stopSessionRecording()` | 4.36.0 | `enableSessionReplay` at setup |
| `captureLog()`, `logger`, the `logs` option | 4.44.0 | Don't add them, and report the minimum |
| `@posthog/react-native-plugin` 2.x for session replay | 4.47.0 | `posthog-react-native-session-replay` |
| `errorTracking.autocapture.nativeCrashes` | 4.47.0 | Don't enable it, and report the minimum |
| `unsetPersonProperties()` | 4.48.0 | Pass a `$unset` array of property names in a `capture()` call's properties |
| `disableRemoteFeatureFlags`, `updateFlags()` | 4.49.0 | Don't add them, and report the minimum |
| `addExceptionStep()` | 4.50.0 | Pass the context as properties to `captureException()` |
| `getAllFeatureFlags()` | 4.53.0 | `getFeatureFlags()` and `getFeatureFlagPayloads()` |
| Per-call `{ sendEvent: false }` on `getFeatureFlag()` and `isFeatureEnabled()` | 4.54.3 | Leave it out, so the call sends `$feature_flag_called` |
| `isFeatureEnabled(key, { defaultValue })` | 4.59.0 | `isFeatureEnabled(key) ?? fallback` |
| `PostHogProvider` `projectToken` prop | 4.84.0 | The `apiKey` prop |

From 4.47.0 the SDK loads `@posthog/react-native-plugin` when it's installed, and falls back to `posthog-react-native-session-replay`. Keep whichever the project already has.

## Changes in 5.x

The framework rules, the product docs, and `EXAMPLE.md` show 5.x. Don't copy these 5.x shapes onto 4.x.

| Feature / API | 4.x | 5.x only |
|---|---|---|
| `PostHogProvider` token prop | `apiKey`, or `projectToken` from 4.84.0 | `projectToken` |
| Flag hooks | `useFeatureFlag(key)`, `useFeatureFlags()`, `useFeatureFlagWithPayload(key)`, and `useFeatureFlagResult(key)` from 4.33.0 | `useFeatureFlagEnabled`, `useFeatureFlagVariantKey`, `useFeatureFlagPayload`, `useActiveFeatureFlags` |
| `onFeatureFlags` callback | Gets the flag map, `(flags) => …` | Gets `({ flags, variants, errorsLoading }) => …` |
| Flag payload | `getFeatureFlagPayload(key)` | `getFeatureFlagResult(key, { sendFeatureFlagEvent: false })?.payload` |
| Per-call flag event option | `{ sendEvent: false }`, from 4.32.0 on `getFeatureFlagResult()` and 4.54.3 on the other flag reads | `{ sendFeatureFlagEvent: false }` |
| A flag missing from loaded flags | `getFeatureFlag(key)` returns `false` | Returns `undefined` |
| Session replay package | `posthog-react-native-session-replay`, or `@posthog/react-native-plugin` 2.x from 4.47.0 | `@posthog/react-native-plugin` 3.x |
| Session replay throttle | `iOSdebouncerDelayMs` and `androidDebouncerDelayMs`, or `throttleDelayMs` from 4.6.0 | `throttleDelayMs` |
| `useNavigationTracker` | `(options, navigationRef, client)` | `(options, client)` |
| AI events | `capture('$ai_generation', …)` | `captureAi('$ai_generation', …)` |
| Person processing per event | None. From 4.24.0 the SDK sets `$process_person_profile` itself and replaces a value you pass | `{ options: { process_person_profile } }` in an event method's options argument |

These shapes are the same on 4.x and 5.x: `capture(event, properties)`, `screen(name, properties)`, `identify(distinctId, properties)`, and `captureException(error, additionalProperties)`.

## Majors before 4.x

This skill also serves 1.x to 3.x. The minimums above count from 4.0.0, so check every call against the installed package. Keep the project's existing setup call.

| Installed major | Setup and options |
|---|---|
| 1.x | `PostHog.setup(...)`, a wrapper around the native iOS and Android SDKs. Options `captureApplicationLifecycleEvents`, `recordScreenViews`, `captureDeepLinks` |
| 2.x | `await PostHog.initAsync(...)` from 2.2.0 |
| 3.x | `new PostHog(token, options)` or `PostHogProvider`. `captureNativeAppLifecycleEvents`, or `autocapture={{ captureLifecycleEvents: true }}` on `PostHogProvider`. `setPersonPropertiesForFlags()` and `setGroupPropertiesForFlags()`, never the deprecated `personProperties()` and `groupProperties()` |
