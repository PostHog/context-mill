# PostHog Spring Boot example

This is a [Spring Boot](https://spring.io/projects/spring-boot) example demonstrating PostHog integration with product analytics, feature flags, and user identification using the server-side Java SDK.

## Features

- **Product analytics**: Track user events and behaviors
- **User identification**: Associate events with a stable UUID via person properties, while signed-out visitors get a random session UUID and personless events
- **Feature flags**: Control feature rollouts with PostHog feature flags
- **Server-side tracking**: All tracking happens server-side with the `posthog-server` SDK
- **Error tracking**: `posthog-spring-boot-starter` captures the exceptions that no code handles
- **Single client bean**: The starter creates one PostHog client for the whole app and flushes it on shutdown

> **Note:** the server SDK has no session replay or surveys.

## Getting started

### 1. Configure environment variables

Copy `.env.example` to `.env` and fill in your values, then export them:

```bash
export POSTHOG_PROJECT_TOKEN=your_posthog_project_token
export POSTHOG_HOST=https://us.i.posthog.com
```

Get your PostHog project token from your [PostHog project settings](https://app.posthog.com/project/settings).

### 2. Run the app

```bash
./gradlew bootRun
```

Open [http://localhost:8000](http://localhost:8000) with your browser to see the app.

## Project structure

```
java-spring-boot/
├── build.gradle                 # Gradle build with the PostHog starter
├── settings.gradle
├── .env.example                 # Environment variable template
├── .gitignore
└── src/main/
    ├── resources/
    │   ├── application.properties   # The PostHog token and host
    │   └── templates/               # Thymeleaf pages
    │       ├── home.html            # Home and login page
    │       ├── burrito.html         # Event tracking
    │       ├── dashboard.html       # Feature flag example
    │       └── profile.html         # Error reporting
    └── java/com/posthog/example/
        ├── Application.java         # Spring Boot entry point
        └── controller/
            └── BurritoController.java      # Events, identify, flags, errors
```

## Key integration points

### PostHog client (build.gradle, application.properties)

`posthog-spring-boot-starter` creates **one client per process** as a `PostHogInterface` bean and closes it on shutdown, which sends the queued events. The token and host come from the environment, so they never live in source:

```properties
posthog.project-token=${POSTHOG_PROJECT_TOKEN:}
posthog.host=${POSTHOG_HOST:https://us.i.posthog.com}
```

Without a token the starter logs a warning and the client does nothing, so inject it without null checks and write no configuration class.

### User identification (controller/BurritoController.java)

Validate login input and skip session creation and event capture when blank. Map each login account to a stable UUID in memory so `distinctId` is never raw PII, and attach `email` or `username` via `userProperty(...)` only when non-blank.

```java
String distinctId = usersByAccount.computeIfAbsent(
        accountKey.toLowerCase(Locale.ROOT),
        ignored -> UUID.randomUUID().toString());
session.setAttribute("userId", distinctId);

PostHogCaptureOptions.Builder options = PostHogCaptureOptions
        .builder()
        .property("login_method", loginMethod);
if (!trimmedEmail.isEmpty()) {
    options.userProperty("email", trimmedEmail);
}
if (!trimmedUsername.isEmpty()) {
    options.userProperty("username", trimmedUsername);
}
posthog.capture(distinctId, "user_logged_in", options.build());
```

### Signed-out visitors (controller/BurritoController.java)

The `visitor` helper returns the distinct id and whether the visitor is anonymous. Signed-in users keep their stable UUID from the session. For everyone else it generates a random UUID, stores it in the cookie-backed session so it is reused for the rest of the visit, and sets `$process_person_profile` to `false` on their events so PostHog does not create a person profile for them.

```java
Visitor visitor = visitor(session);

PostHogCaptureOptions.Builder options = PostHogCaptureOptions
        .builder()
        .property("total_considerations", count);
if (visitor.anonymous()) {
    options.property("$process_person_profile", false);
}
posthog.capture(visitor.id(), "burrito_considered", options.build());
```

Feature flags use the same visitor id, so flag evaluation works for anonymous visitors too.

### Event tracking (controller/BurritoController.java)

```java
Visitor visitor = visitor(session);
PostHogCaptureOptions.Builder options = PostHogCaptureOptions
        .builder()
        .property("total_considerations", count);
posthog.capture(visitor.id(), "burrito_considered", withPersonProfile(options, visitor).build());
```

### Feature flags (controller/BurritoController.java)

Evaluate flags once per request, then read individual flags off the snapshot. Avoid the deprecated per-flag helpers.

```java
PostHogFeatureFlagEvaluations flags = posthog.evaluateFlags(userId);
showNewFeature = flags.isEnabled("new-dashboard-feature");
```

### Error tracking

The starter captures the exceptions that no code handles: from controllers, filters and views, from `@Async` and `@Scheduled` methods, and from a failed start. It leaves responses, logs and exception handlers as they are, and leaves out 4xx responses. Write no exception handler for PostHog.

An exception that the app handles itself, such as the one on the profile page, is captured where it is caught:

```java
try {
    riskyOperation();
} catch (RuntimeException e) {
    posthog.captureException(e, userId, properties);
}
```

## Learn more

- [PostHog Java integration](https://posthog.com/docs/libraries/java)
- [PostHog feature flags](https://posthog.com/docs/feature-flags)
- [PostHog error tracking for Java](https://posthog.com/docs/error-tracking/installation/java)
- [PostHog documentation](https://posthog.com/docs)
- [Spring Boot documentation](https://spring.io/projects/spring-boot)
