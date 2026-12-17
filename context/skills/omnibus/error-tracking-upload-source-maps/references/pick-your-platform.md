# Pick your platform's page first

This skill carries the page of every platform PostHog uploads for. Read the project's manifests, pick one platform by the rules below, the first match wins, and follow only its page with the steps in `SKILL.md`.

- `react-native` or `expo` in the `package.json` dependencies: `react-native.md`. A React Native repo also holds an `ios/Podfile`, an `.xcodeproj` and Gradle files for its native shells, so this rule wins over every native rule below. The iOS or Android page uploads no JavaScript source maps, and every JavaScript stack trace stays minified.
- `pubspec.yaml`: `flutter.md`.
- An `.xcodeproj`, a `Podfile` or a `Package.swift`: `ios.md`.
- A Gradle build file that applies `com.android.application` or `com.android.library`, or an `AndroidManifest.xml`: `android.md`. A Gradle project without them is a JVM server: see the next rule.
- A JVM server, built by Gradle without the Android markers above or by Maven (`pom.xml`): `java.md`. It uploads the Java and Kotlin sources, so frames show the code around each line.
- `go.mod`: `go.md`.
- `Cargo.toml`: `rust.md`.
- `astro` in the `package.json` dependencies: stop, and tell the user that Astro is not supported. Astro puts small scripts into the HTML, so a build often writes a `.map` file with no `.js` file beside it, and the upload then fails the whole build. This rule wins over every `package.json` rule below, even when the project also depends on `vite`.
- Otherwise, the tool that the production `build` script runs decides, in this directory or in a package below it: `nuxt build`: `nuxt.md`. `next build`: `nextjs.md`. `ng build`: `angular.md`. `vite build`, or a CLI built on Vite such as `react-router build`: `vite.md`. `webpack`: `webpack.md`. `rollup`: `rollup.md`. `bun build`, to a bundle or to a `--compile` executable: `bun.md`. `tsc`, `nest build`, or esbuild on server-only code: `node.md`.
- Only when the build script names none of these, the `package.json` dependencies decide: `nuxt`: `nuxt.md`. `next`: `nextjs.md`. `@angular/core`: `angular.md`. `vite`: `vite.md`. `webpack`: `webpack.md`. `rollup`: `rollup.md`. `react`: `react.md`. Any other browser JavaScript: `web.md`. A test runner or a dev server does not count: a `vite` that only runs vitest, or a `webpack` that only serves hot reload, builds nothing that ships.

Some projects have nothing to upload. Their stack traces are already readable, so tell the user that and change no build:

- Server JavaScript that no build compiles or bundles, because it runs as written. This includes an app that Bun runs from its source.
- Python, Ruby and PHP apps. These link each production deploy to a release instead: load the `error-tracking-link-releases` skill and follow it.
- Elixir and .NET.

A Node.js service that `tsc` compiles is not one of them: it ships compiled output, so it takes `node.md`.
