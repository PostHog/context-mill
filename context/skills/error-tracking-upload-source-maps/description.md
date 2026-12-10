# Upload source maps to PostHog for {display_name}

This skill helps you upload source maps (or platform debug symbols) so PostHog Error Tracking can resolve minified stack traces back to your original source.

## Reference files

{references}

The overview lists every supported framework and build tool. The CLI reference covers hog, PostHog's command line. `hog error-tracking process` injects chunk IDs into JavaScript bundles and uploads their maps in one step. `hog error-tracking upload` uploads native debug symbols (dSYMs, ELF and Mach-O binaries, Flutter Dart AOT symbols) and ProGuard mappings, with no inject step. `hog et` is short for `hog error-tracking`.

Every upload runs hog. When the project already uploads with PostHog's previous CLI, move that step to hog with the [migration guide](https://posthog.com/docs/cli/migrating.md): it maps every old command, flag and environment variable to hog.

## Steps

The stages of wiring up source map upload, in order. Each step has a short overview, gotchas under **Tips**, and per-technology notes under **Examples**. The reference files cover the platform integrations. For Flutter Dart AOT symbols, use the build and upload steps below.

### Install hog and pick how it logs in

The upload runs hog. How hog gets onto the build machine, and how it logs in, depends on the platform and on where the build runs.

hog logs in one of three ways, and never with the public project token the SDK uses at runtime:

- **A developer machine**: `hog auth login`, once per machine and project. A person approves it in the browser. It stores the login in the system keychain and writes `host` and `projectId` to `posthog.json`. When PostHog's previous CLI was logged in on the machine, `hog auth migrate` moves that login to hog instead.
- **CI on GitHub Actions, GitLab.com or Depot CI**: the job's OIDC token, so CI stores no key at all. A person runs `hog ci setup --scope error_tracking:write` once in the repository, and an organization admin approves it in PostHog. See "Set up CI for automatic uploads".
- **Everywhere else**: a personal API key with the `error_tracking:write` scope, in `HOG_PERSONAL_API_KEY`. That covers other CI providers and machines where nobody can log in. Builds inside `docker build` or over SSH can use one too, but on GitHub Actions, GitLab.com and Depot CI, uploading from the runner needs no key (see "Set up CI for automatic uploads"). The quickest path is the "Source map upload" preset on PostHog's personal API keys settings page.

#### Tips
- The public project token (the one in your SDK `init`) will **not** work for uploads. It has no write scope for symbol sets.
- You can't log in for the user. `hog auth login` and `hog ci setup` both need a person to approve in the browser. An agent can start `hog auth login --region us` (or `--region eu`, or `--host <url>` for self-hosted), which exits with code 3 and prints a link: give the link to the user, then run `hog auth login --wait` once they approve.
- Personal API keys can't be minted programmatically. The user creates one by hand in PostHog settings, then stores the value as a secret.
- Never hardcode a key in source or put it in `posthog.json`. It belongs in an environment variable or a gitignored env file.
- `HOG_PERSONAL_API_KEY` wins over the OIDC token and over a stored login. Don't set it where the build should use one of those.

#### Examples
- **Bundler plugins** (`@posthog/nextjs-config`, `@posthog/webpack-plugin`, `@posthog/rollup-plugin`, `@posthog/nuxt`): the plugin depends on hog and runs it, from `@posthog/nextjs-config` 1.13.0, `@posthog/webpack-plugin` 1.9.0, `@posthog/rollup-plugin` 1.7.0 and `@posthog/nuxt` 1.10.0. Install the latest plugin and nothing else.
- **A JavaScript project that runs hog itself** (Node / tsc, or a post-build step): add `hog` to the project's dev dependencies with its package manager, so the build script and CI run the same version: `npm install -D hog`, `pnpm add -D hog`, `yarn add -D hog`, `bun add -d hog`.
- **iOS, Android, React Native, Flutter, Go, Rust**: hog has to be installed on every machine that runs the release build. Do not install it globally yourself unless the user asks you to. Name the install as a follow-up for the user, with one of `curl -fsSL https://releases.posthog.com/hog/install.sh | sh` (macOS and Linux), `brew install posthog/tap/hog`, or `npm install -g hog`. In GitHub Actions, the `PostHog/setup-hog@v1` action installs it. Every install puts `hog-worker` next to `hog`: a Dockerfile or cache that copies hog must copy both into the same folder.

### Write posthog.json

`posthog.json` is the project file hog reads, from the current folder up to the git root. It never holds a key, so it is committed, and it tells hog the PostHog host and project to upload to, locally and in CI.

#### Tips
- Put it next to the project's root manifest (`package.json`, `build.gradle(.kts)`, `go.mod`, `Cargo.toml`, `pubspec.yaml`, the `.xcodeproj`). In a monorepo, give each app its own file in its own folder: the closest one wins.
- `host` is the PostHog **app** host, `https://us.posthog.com` or `https://eu.posthog.com`, never the `*.i.posthog.com` ingestion host the SDK sends events to. A self-hosted instance uses its own URL.
- `projectId` is the project's numeric ID, from your project context.
- When the file already exists, add or correct `host` and `projectId` and keep every other key (`languages`, `endpoints`, `errorTracking`, `cli`). `hog auth login` writes the same two keys itself.
- A CI job that logs in with OIDC reads `host` from `posthog.json` only when it is PostHog Cloud. A self-hosted instance also needs `HOG_HOST` in the job.
- When hog is installed, `hog config check` validates the file.

#### Examples
- **Every project**:
  ```json
  {
    "$schema": "https://raw.githubusercontent.com/PostHog/posthog/master/hog/posthog.schema.json",
    "host": "https://us.posthog.com",
    "projectId": 12345
  }
  ```
  Replace the host and the project ID with the ones from your project context.
- **Optional release and sources**: `errorTracking.release.name` names the release for every upload, and `errorTracking.sources` lists the build output folders, so `hog error-tracking process` and `upload` need no path. Each source path is relative to `posthog.json` and must be inside the project.
  ```json
  {
    "errorTracking": {
      "release": { "name": "my-app" },
      "sources": [{ "path": "dist" }]
    }
  }
  ```

### Check the SDK and plugin versions

The platform integrations run hog only from a minimum version. Check the version the project resolves before you wire the upload, and upgrade it or leave the upload out as below.

#### Tips
- Read the resolved version, not a range: the JavaScript lockfile (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`), `Package.resolved` for Swift Package Manager, `pubspec.lock` for Flutter, and the `com.posthog.android` plugin entry in `build.gradle(.kts)`, `settings.gradle(.kts)` or `gradle/libs.versions.toml`.
- **At or above the minimum**: wire the upload as the next steps describe.
- **Below the minimum, in the same major**: upgrade the package to the latest version of that major as part of the setup, with the project's package manager or build file. Look the version up; never write it from memory.
- **Below the minimum, and only a new major reaches it**: don't upgrade it. A major upgrade carries breaking changes beyond error tracking. Set up error tracking without that symbol upload build step, and list "upgrade `<package>` to `<version>` to upload symbols" as a follow-up for the user. Exceptions are still captured; their stack traces from that platform stay unresolved until the upgrade.

#### Examples
| Package | Uploads with hog from | Below the minimum |
| --- | --- | --- |
| `@posthog/nextjs-config` | 1.13.0 | Upgrade within 1.x |
| `@posthog/webpack-plugin` | 1.9.0 | Upgrade within 1.x |
| `@posthog/rollup-plugin` | 1.7.0 | Upgrade within 1.x |
| `@posthog/nuxt` | 1.10.0 | Upgrade within 1.x |
| `posthog-ios` (its `upload-symbols.sh`) | 4.2.4 | 4.x: upgrade within 4.x. 3.x: leave out the dSYM Run Script phase; follow-up "upgrade posthog-ios to 4.2.4 or later, with Swift Package Manager, to upload symbols" |
| `com.posthog.android` Gradle plugin | 1.9.0 | Upgrade within 1.x |
| `posthog-react-native` (JavaScript source maps, and the Gradle plugin Expo adds) | 4.90.0 | 4.x: upgrade within 4.x. Older majors: leave out the upload; follow-up "upgrade posthog-react-native to 4.90.0 or later to upload source maps" |
| `@posthog/react-native-plugin` (native iOS symbols) | 3.0.0, with posthog-ios 4.2.4 or later resolved | 2.x: leave `uploadNativeSymbols` off; follow-up "upgrade @posthog/react-native-plugin to 3.0.0 or later to upload symbols". JavaScript source maps still upload. |
| `posthog_flutter` (iOS native dSYMs) | 6.0.0, with posthog-ios 4.2.4 or later resolved | 5.x: leave out the iOS dSYM Run Script phase; follow-up "upgrade posthog_flutter to 6.0.0 or later to upload symbols". Dart AOT symbols, web source maps and Android mappings still upload. |

The Gradle plugin is versioned separately from the `posthog-android` SDK: check the plugin's own version. With `@posthog/react-native-plugin` 3.x or `posthog_flutter` 6.x, a `Package.resolved` that pins posthog-ios 4.2.2 or 4.2.3 is the same-major case: update the posthog-ios package to its latest 4.x.

### Apply build-config changes

Wire source map or debug-symbol generation and upload into your **production build** so every deploy ships matching artifacts. Web builds use a bundler plugin, or `hog error-tracking process` after the build (it injects chunk IDs and uploads maps). Native and Flutter Dart AOT builds upload the build's debug symbols with `hog error-tracking upload`, or through the platform integration that runs hog for them. Follow the {display_name} reference for platform-native integrations.

#### Tips
- If you run hog directly (no framework or bundler plugin), generating the maps is **your** responsibility. hog only injects chunk IDs into, and uploads, maps your build already produced. Two things must be true before `hog error-tracking process` works:
  - Source maps are emitted next to your output bundles (e.g. `.js.map` files).
  - The maps include `sourcesContent` (the original source embedded inside the map). Without it PostHog has the line/column mappings but not the code, so traces can't be fully resolved.
- **Inject before deploy**: the *injected* bundles must be the ones shipped to production. Bundles missing the `//# chunkId=…` comment can't be matched to uploaded maps.
- Wire injection and upload into the build itself (plugin, post-build script, or CI step). Manual uploads drift from deployed code.
- **A build that can't log in must still pass.** A teammate's checkout and a pull-request build have no login. The PostHog bundler plugins default `sourcemaps.enabled` to `true`, then stop the build with `projectId is required when sourcemaps are enabled` when the project ID is missing, and fail when hog can't log in. Use the project ID as the switch: `sourcemaps: { enabled: Boolean(process.env.POSTHOG_PROJECT_ID) }`, with `projectId: process.env.POSTHOG_PROJECT_ID`, using the variable name this project settled on. With the upload off, the plugin checks nothing. Leave `personalApiKey` out of the plugin config: hog logs in itself, with `hog auth login` on a developer machine and with the CI job's OIDC token after `hog ci setup`. On a CI provider hog's OIDC doesn't support, set `HOG_PERSONAL_API_KEY` as a job secret: hog reads it from the environment, so the config stays the same. Set the project ID only where the build can log in. For a direct hog step, add `--no-fail`: hog prints why it skipped and the build continues.
- **Don't ship source maps publicly**: omit `.map` files from the deployed artifact, or use hidden source maps. Uploaded maps live in PostHog, not on your origin. `hog error-tracking process --delete-after` deletes the maps once they upload.
- **Link each release to its commit.** hog detects the commit from the CI's git variables or a `.git` directory. See "Associate the release with a git commit" for making those reachable in Docker and CI builds.
- **Never write a dependency version from memory.** When a variant needs hog or a plugin *inside the project* (the JS/web build tools: Node, web, Next.js, React, Angular, Nuxt, Vite, Webpack, Rollup), install it with the project's package manager pinned to `latest` (`npm install --save-dev hog@latest`, `pnpm add -D @posthog/nextjs-config@latest`) and let the manager write the resolved version into `package.json`. A version recalled from memory is usually far behind, and below the minimums under "Check the SDK and plugin versions". iOS, Android, React Native, Flutter, Go and Rust are the exception: they need hog on the build machine, not as a project dependency.
- **Match the project's package manager, not the docs'.** Example commands in the docs install with `npm`. Before any install, detect the real manager from the lockfile (`pnpm-lock.yaml` → `pnpm add -D`, `yarn.lock` → `yarn add -D`, `bun.lock` → `bun add -d`, `package-lock.json` or none → `npm install --save-dev`) and translate the command. This matters in monorepos: npm fails on `workspace:*` dependencies with `EUNSUPPORTEDPROTOCOL`, so an npm install copied into a pnpm workspace cannot succeed, and no npm flag fixes it. Switch the command to the detected manager instead of retrying.

#### Examples
- **Node / tsc** Emit maps with embedded sources by setting both in `tsconfig.json`: `"sourceMap": true` and `"inlineSources": true`. Add hog to the project with `npm install --save-dev hog@latest` (or the project's package manager), so the build script and CI run the same binary. Never hand-write the version string. Then run `hog error-tracking process <build output dir> --no-fail` as a post-build step. It injects chunk IDs and uploads in one pass.
- **Vite / Webpack / Rollup** Prefer the bundler plugin from the reference over running hog yourself. It injects and uploads in one pass. For Vite and Rollup, make sure the bundler is configured to emit source maps. **Webpack is the exception:** with `sourcemaps.enabled`, the PostHog webpack plugin adds its own `SourceMapDevToolPlugin`, so do not also set a `devtool` that emits maps. Remove `devtool: 'source-map'` or `'hidden-source-map'`, or set `devtool: false`. When both emit `[file].map`, the build fails with `Conflict: Multiple assets emit different content to the same filename index.js.map` and nothing uploads.
- **iOS (Xcode)** iOS uploads **dSYM debug symbols**, not source maps. The upload script in posthog-ios 4.2.4 and later runs hog, which has to be installed on the build machine. With posthog-ios 3.x, leave this phase out (see "Check the SDK and plugin versions"). Required target changes:
  1. `DEBUG_INFORMATION_FORMAT = dwarf-with-dsym` for Release.
  2. `ENABLE_USER_SCRIPT_SANDBOXING = NO`.
  3. A Run Script phase, ordered last, with `$(DWARF_DSYM_FOLDER_PATH)/$(DWARF_DSYM_FILE_NAME)/Contents/Resources/DWARF/$(EXECUTABLE_NAME)` in its Input Files, calling the SDK's bundled script. Do not hand-roll the upload:
     `POSTHOG_INCLUDE_SOURCE=1 "${BUILD_DIR%/Build/*}/SourcePackages/checkouts/posthog-ios/build-tools/upload-symbols.sh"`
  Copy the invocation verbatim, with the `POSTHOG_INCLUDE_SOURCE=1` prefix. When the key lives in an env file, add the prefix from "Make credentials available at build time".
- **Android (Gradle)** Android uploads **ProGuard/R8 mapping files**, not source maps. Apply the `com.posthog.android` Gradle plugin on the **app module's** `build.gradle(.kts)` (never the root project), per the reference. The plugin hooks the build and uploads automatically, so do not hand-roll an upload step. Gotchas:
  1. The plugin only hooks minified variants. If the release build type has `isMinifyEnabled = false`, set it to `true` (keep the existing `proguardFiles` line) or nothing is uploaded.
  2. Use plugin 1.9.0 or later, which runs hog (see "Check the SDK and plugin versions"). hog has to be installed on the build machine.
  3. The Gradle plugin is versioned separately from the `posthog-android` SDK. Never reuse the SDK version in `id("com.posthog.android") version "…"`.
- **Go** Go uploads **native debug symbols**, not source maps, and there is no inject step. The binary's identity (GNU build ID on Linux, Mach-O UUID on macOS) links frames to the uploaded symbols. The upload is a standalone hog step after the build: `hog error-tracking upload <bin dir>` (add `--include-source` so PostHog can show source context around frames). Wire it into the same script or pipeline that produces the production binary. Every build gets its own identity, so re-upload for each deployed build. Gotchas:
  1. On Linux, Go emits no GNU build ID by default. Build with `go build -ldflags="-B gobuildid"`. The flag matters at runtime too, not only for upload: without it the SDK can't identify the running binary and falls back to plain runtime-resolved frames.
  2. On macOS, disable DWARF compression instead: `go build -ldflags="-compressdwarf=false"`. Symbolication can't read the compressed form (the Mach-O UUID identity is automatic).
  3. Never build with `-ldflags="-s"` or `-ldflags="-w"` (they strip the DWARF, leaving nothing to upload), and avoid `-trimpath` (it rewrites the source paths `--include-source` reads from).
  4. Requires posthog-go 1.22.0+. Older SDKs never emit the instruction addresses and `$debug_images` that server-side symbolication needs, so uploaded symbols would sit unused. If go.mod pins an older version, upgrade it as part of this step: `go get github.com/posthog/posthog-go@latest && go mod tidy`.
  5. Windows binaries aren't supported yet. The SDK falls back to plain runtime frames there.
- **Rust (Cargo)** Rust uploads **native debug symbols**, not source maps, and there is no inject step. The build ID baked into the binary links frames to the uploaded symbols. The upload is a standalone hog step after the build: `hog error-tracking upload target/release` (add `--include-source` so PostHog can show source context around frames). Wire it into the same script or pipeline that produces the production binary. Each build has its own build ID, so symbols must be re-uploaded for every deployed build. Gotchas:
  1. Release builds omit debug info by default. Set `debug = "line-tables-only"` under `[profile.release]` in `Cargo.toml` (enough for file, line, and inline resolution), per the reference.
  2. On macOS also set `split-debuginfo = "packed"` in the same profile. The default leaves debug info in intermediate object files, and no `.dSYM` bundle is produced for hog to upload.
  3. Set `codegen-units = 1` in the same profile, or change it to 1 if the profile sets it. With more than one codegen unit, ThinLTO gives a function that several units share a `.llvm.<hash>` suffix, and on macOS `dsymutil` maps some of those copies to the wrong address and leaves them out of the `.dSYM`. Their frames, often the `#[tokio::main]` body that calls `capture_exception`, then show no file or line.
  4. If the profile sets `strip` explicitly, set it to `"none"`. A stripped binary leaves nothing to upload.
  5. In a Cargo **workspace**, `[profile.*]` settings are only honored in the workspace root `Cargo.toml`, so put the debug-info profile there, not in a member crate. The build output is the workspace-level `target/release`, so point the upload at that. Resolve the root with `cargo locate-project --workspace --message-format plain` (prints the root manifest path). `posthog.json` and any gitignored `.env` belong next to that root manifest too.
- **Next.js / Nuxt / Angular** Use the framework's documented source-map upload integration from the reference. These own their build pipeline, so configure upload there rather than bolting on a separate hog step.
- **Nuxt** Configure `sourcemaps` under `posthogConfig` in `nuxt.config.ts` (`@posthog/nuxt` 1.10.0 or later), with no `personalApiKey`:
  ```ts
  sourcemaps: {
    enabled: Boolean(process.env.POSTHOG_PROJECT_ID),
    projectId: process.env.POSTHOG_PROJECT_ID,
  },
  ```
  Locally, the user runs `hog auth login` once. In CI, a person runs `hog ci setup --scope error_tracking:write` once in the repository and an organization admin approves it, so the job uploads with its OIDC token. Set `POSTHOG_PROJECT_ID` in the CI job that builds for production.
  Gotchas:
  1. Upload through `@posthog/nuxt` even when the app already starts PostHog in its own Nuxt or Nitro plugins. The module adds its own client and server plugins, so move the app's init options into `posthogConfig` (`clientConfig`, `serverConfig`), remove the app's own PostHog plugins, and read the client with the module's `usePostHog()`. Never leave two clients running. The module takes only plain data: when the existing setup needs a function such as `before_send`, or the app runs Nuxt 3.6 or earlier, keep the app's setup and run hog from the `nitro:build:public-assets` hook, as the reference's Nuxt 3.6 section does.
  2. Never run hog on `.output` after `nuxt build` finishes: not in the `close` hook, a `postbuild` script or a later pipeline step. Nitro records the size of each public file during the build and serves every file hog changed cut short at that size, so the app fails to load in the browser. The reference's prose names the `close` event, but its code uses `nitro:build:public-assets`: follow the code.
- **React Native (Expo)** Per the reference: add the `posthog-react-native/expo` plugin entry to `plugins` in `app.json`, and switch `metro.config.js` to `getPostHogExpoConfig` from `posthog-react-native/metro`. The reference badges **native crash symbolication** as *optional*. Here it is not: enable `uploadNativeSymbols` with source inclusion on the plugin entry.
  Gotchas:
  1. Use `posthog-react-native` 4.90.0 or later, whose JavaScript source map scripts run hog. Native iOS symbols upload through the posthog-ios that `@posthog/react-native-plugin` installs: 3.x installs posthog-ios 4.2.x, which runs hog. With plugin 2.x, leave `uploadNativeSymbols` off and list the upgrade as a follow-up (see "Check the SDK and plugin versions").
  2. You **must** also enable native crash autocapture (`errorTracking.autocapture.nativeCrashes`) in the SDK setup and install the `@posthog/react-native-plugin` package it depends on, per the reference.
- **Flutter** Wire the upload path for each platform the app ships (`web/`, `android/`, `ios/`). Dart AOT symbols and Android/iOS native crash symbols are separate uploads.
  - **Web** Run `flutter build web --source-maps`, then `hog error-tracking process build/web` as a post-build step.
  - **Android and iOS Dart AOT** Use `posthog_flutter` 5.58.0 or later. Build release artifacts with `--split-debug-info`: `flutter build apk --release --split-debug-info=build/posthog-symbols/android` and `flutter build ipa --release --split-debug-info=build/posthog-symbols/ios` (on macOS). Add `--obfuscate` to the build command if the app uses obfuscation. From the Flutter project root, upload the matching `.symbols` files after each build with `hog error-tracking upload build/posthog-symbols/android` or `hog error-tracking upload build/posthog-symbols/ios`. Use separate or cleaned symbol directories for each deployed build. Run this on the build machine and never rebuild the app between the upload and deployment.
  - **Optional Dart source context** To show source lines as well as function names and line numbers, add `--include-source` to the Dart symbol upload command. hog has no `--source-root`, so it bundles every source file the debug info names that it can read, not only the files under `lib/`. Review that with the user before opting in. Without the flag, only symbols are uploaded.
  - **Android Java/Kotlin crashes** Follow the **Android (Gradle)** bullet above, on `android/app/build.gradle.kts` (never `android/build.gradle.kts`). Flutter's `android/settings.gradle.kts` owns plugin versions: declare `id("com.posthog.android") version "<latest>" apply false` there, then apply it versionless in the app module. Skip that bullet's `isMinifyEnabled` step, because Flutter always shrinks release builds.
  - **iOS native crashes** Follow the **iOS (Xcode)** bullet above, on the **Runner** target in `ios/Runner.xcworkspace`. `posthog_flutter` 6.0 and later install posthog-ios 4.x with Swift Package Manager, so use the script path above. With `posthog_flutter` 5.x, leave this phase out and list the upgrade as a follow-up (see "Check the SDK and plugin versions").

  Dart exceptions do not need `captureNativeExceptions`. Set `captureNativeExceptions = true` in `PostHogConfig.errorTrackingConfig` to capture native Android and iOS exceptions; it defaults to `false`. Dart AOT symbols resolve Dart frames from the same release build, but they do not restore obfuscated exception class names or add source context to ordinary Dart traces without matching AOT metadata.

### Make credentials available at build time

hog has to find a login **when the build runs**. A stored `hog auth login` and the CI job's OIDC token need nothing here: hog finds them itself. A personal API key has to reach hog, either as `HOG_PERSONAL_API_KEY` in the environment or in a gitignored env file that hog is pointed at. Whether `.env` is auto-loaded depends on the technology.

#### Tips
- **Auto-loads `.env`**: Next.js, Nuxt and similar frameworks read `.env` into the build for you. The plugins pass the variables on to hog, so there is nothing extra to do.
- **Vite is a partial exception**: it auto-loads `.env` into `import.meta.env` for client code (only `VITE_`-prefixed vars), but does **not** put vars in `process.env` for your config to read. The plugin settings (`POSTHOG_*`, not `VITE_`-prefixed) are read when the plugin is constructed, so load them yourself. See the Vite example below.
- **Does NOT auto-load `.env`**: Rollup, plain webpack, and plain Node scripts. Load it explicitly: add `dotenv` (`require('dotenv').config()`, or `import 'dotenv/config'` for ESM) at the top of the bundler/config file.
- **Separate-process gotcha**: a direct `hog` step (in a `package.json` script, a Makefile, a Gradle or Xcode phase) is a **separate child process** and will *not* see env vars a loader set inside the bundler config. Point hog at the file with `--dotenv-file <relative-path>`, or set `HOG_DOTENV_FILE`. hog takes the flag before or after the subcommand.
- **`--dotenv-file` only when the key is in the file.** hog reads `HOG_PERSONAL_API_KEY` (and `HOG_PROJECT_ID` and `HOG_HOST`, when `posthog.json` doesn't name them) from the file. When the file exists but holds no key, hog stops instead of trying the stored login or the OIDC token, so leave the flag out on a machine that uses `hog auth login`. A missing file only prints a warning, so the same command works in CI, where the file doesn't exist.
- **`process` checks the login first when it resolves a release.** With a release from the flags, `posthog.json` or git, `hog error-tracking process` logs in before it injects anything, so a build that can't log in fails before it changes a file. Without a release, it injects first and then fails at the upload. It can still appear to work on a machine where someone once ran `hog auth login`. That login won't exist in CI or on a teammate's machine.
- **Native integrations need hog on the build machine.** The iOS script, the Gradle plugin and the React Native scripts run the `hog` they find on the machine. Install it there (see "Install hog and pick how it logs in"), and write only the `HOG_*` names.
- **iOS / Xcode** No loader. With a stored `hog auth login`, the Run Script phase needs nothing more. With a key in a gitignored `.env` next to the `.xcodeproj`, prefix the Run Script invocation with `HOG_DOTENV_FILE="${SRCROOT}/.env"`.
- **Android / Gradle** Gradle does not read `.env`. With a key in a gitignored `.env`, name it in the Gradle root's `gradle.properties` (see the Android example). Real environment variables still win, so the same wiring works in CI.
- **React Native (Expo)** Add `"dotenvFile": ".env"` to the `posthog-react-native/expo` plugin entry's options in `app.json` (needs posthog-react-native 4.60.0 or later; bump the package if older). No Xcode or Gradle wiring needed, because the plugin handles the native hooks. In CI, set the values as job secrets instead.
- **Flutter** Keep one gitignored `.env` at the Flutter project root, next to `posthog.json`. Run Dart AOT uploads from that root, with `--dotenv-file .env` when the key is in the file. In CI, pass `HOG_PERSONAL_API_KEY` as a secret to the upload step instead, or use the OIDC token. Do not pass upload credentials to the app or require them for builds without an upload. The native sub-projects sit one level down, so their separate upload steps reach *up* for the file:
  - Web: `hog error-tracking process build/web --dotenv-file .env`.
  - Android native mappings: `posthog.dotenvFile=../.env` in `android/gradle.properties`, because Gradle's root project is `android/`, not the Flutter root.
  - iOS native dSYMs: `HOG_DOTENV_FILE="${SRCROOT}/../.env"` before the Run Script invocation, because `SRCROOT` is `ios/`.
- **Go / Rust** The upload is always a standalone hog step after the compiler runs, so the separate-process rule applies. With a key in the env file, pass it explicitly: `hog error-tracking upload <output dir> --dotenv-file .env`.

#### Examples
- **Next.js / Nuxt** Auto-load `.env` at build time. Put the vars there and you're done.
- **Vite** Export `vite.config` as a function and merge `loadEnv` into `process.env` so the config (and the PostHog plugin) can read the upload settings. Pass `''` as the third arg so non-`VITE_` vars like `POSTHOG_PROJECT_ID` are included, because the default `'VITE_'` prefix skips them:
  ```ts
  import { defineConfig, loadEnv } from 'vite';

  export default ({ mode }) => {
    process.env = { ...process.env, ...loadEnv(mode, process.cwd(), '') };
    // process.env.POSTHOG_PROJECT_ID is now readable by the plugins below
    return defineConfig({
      plugins: [/* … posthog source map plugin … */],
    });
  };
  ```
- **Rollup / webpack / plain Node** Add `import 'dotenv/config'` (or `require('dotenv').config()`) at the top of the config/entry file so the loader runs before the build reads the vars.
- **Standalone hog step** With a stored login, no flag is needed. With the key in `.env`, pass the file to the `process` invocation:
  ```json
  "build": "tsc && hog error-tracking process ./dist --release-name my-app --dotenv-file .env --no-fail"
  ```
- **iOS (Xcode)** With a key in a gitignored `.env` next to the `.xcodeproj`: `HOG_DOTENV_FILE="${SRCROOT}/.env" POSTHOG_INCLUDE_SOURCE=1 "${BUILD_DIR%/Build/*}/SourcePackages/checkouts/posthog-ios/build-tools/upload-symbols.sh"`. No Xcode project wiring beyond the Run Script phase. In CI, use the OIDC token or set `HOG_PERSONAL_API_KEY` as a job secret instead, with no `.env` on the runner.
- **Android (Gradle)** With a key in a gitignored `.env` at the Gradle project root, add this line to the root `gradle.properties`:
  ```properties
  posthog.dotenvFile=.env
  ```
  Relative paths resolve against the Gradle root project. The upload tasks hand the file to hog. In CI, use the OIDC token or set `HOG_PERSONAL_API_KEY` as a job secret instead, with no `.env` on the runner. To set the values in the build script instead, the reference shows the `PostHogCliExecTask` properties (`postHogHost`, `postHogProjectId`, `postHogApiKey`).
- **Go** With a key in a gitignored `.env` at the module root: `hog error-tracking upload <bin dir> --dotenv-file .env`. In CI, use the OIDC token or set `HOG_PERSONAL_API_KEY` as a job secret, with no `.env` on the runner, and scope it to the upload step only. The build itself does not need the credentials.
- **Rust (Cargo)** With a key in a gitignored `.env` at the crate root: `hog error-tracking upload target/release --dotenv-file .env`. In CI, use the OIDC token or set `HOG_PERSONAL_API_KEY` as a job secret, with no `.env` on the runner, and scope it to the upload step only. `cargo build` runs dependency build scripts and does not need the credentials.

### Write credentials to the env file

Write the upload settings into the env file your build reads, when this machine uploads with a personal API key. Reuse the file the project already uses. Don't introduce a second one. With a stored `hog auth login` there is no key to write: `posthog.json` already names the host and project.

#### Tips
- Picking the file: if an env file already contains PostHog vars (`POSTHOG_*` / `NEXT_PUBLIC_POSTHOG_*`), use that one. Otherwise, if exactly one env file exists use it; if several exist prefer `.env`. Only create a new file when none exists, and make sure it is gitignored.
- Variable names depend on which uploader you wired:
  - hog directly, or a platform integration that runs it (iOS script, Gradle plugin, React Native scripts) → `HOG_PERSONAL_API_KEY`. The project ID and host come from `posthog.json`. Add `HOG_PROJECT_ID` and `HOG_HOST` only to override it.
  - bundler-plugin variants → no key: the plugin config reads none, and hog uses `hog auth login`. Write only the switch the config reads, usually `POSTHOG_PROJECT_ID`, and only on a machine that has logged in.
- **Write one set only: the names the mechanism you actually wired reads.** The uploader you chose in "Apply build-config changes" decides the names. The other set is never read by anything in the project. Writing both as a fallback leaves live credentials in the user's env file that no code consumes. If you are unsure which names apply, re-read the config you just wrote and use the names it references.
- hog reads only the `HOG_*` names. When the file already holds the previous CLI's upload variables, rename them to the `HOG_*` names the [migration guide](https://posthog.com/docs/cli/migrating.md) lists and keep the values. If you can't edit the file, list the renames as a follow-up.
- With a personal API key, the host defaults to US Cloud. Set `HOG_HOST` (or the plugin's host) next to the key for EU Cloud or self-hosted. hog stops with `host_mismatch` when `posthog.json` names another host than the key's.
- In CI/CD, set the same vars as secrets, or use the OIDC token. Never commit the key.

### Identify the build and run commands

Resolve two concrete commands for this project: the production **build** command (the one that uploads source maps) and the **run** command that launches the built app (so a test error can be triggered against the real artifact).

#### Tips
- Resolve real commands from the project's actual scripts/config, with the correct package manager. Never leave a generic "start the app".
- When a build artifact is involved, prefer the command that serves the *production* build over the dev server.
- Add `--dotenv-file .env` to the hog commands below only when the key lives in that file (see "Make credentials available at build time").

#### Examples
- **Next.js** Build: `npm run build` (`next build`). Run: `npm run start` (`next start`).
- **Vite** Build: `npm run build`. Run: `npm run preview`.
- **Plain Node** Build: `npm run build`. Run: `node <built entry>`. Read package.json `main`/`bin` and the build output dir to name the real file (e.g. `node dist/index.js`).
- **Android** Build: `./gradlew assembleRelease`. Run: launch on a device/emulator (Android Studio, or `./gradlew installRelease`).
- **iOS** Local build and run are one step: Xcode Run with Build Configuration = Release. `xcodebuild` is CI-only.
- **React Native (Expo)** Build and run are one step per platform: `npx expo run:ios --configuration Release` / `npx expo run:android --variant release`.
- **Go** Build: `go build -ldflags="-B gobuildid" -o bin/<app> . && hog error-tracking upload ./bin` (macOS: `-ldflags="-compressdwarf=false"` instead). The upload is a separate hog step, so the resolved build command must include it (use the project's Makefile/script target instead when you wired the upload into one). Run: `./bin/<app>`.
- **Rust** Build: `cargo build --release && hog error-tracking upload target/release`. The upload is a separate hog step, so the resolved build command must include it (use the project's build script/Makefile target instead when you wired the upload into one). Run: `./target/release/<binary>`. Read the binary name from `Cargo.toml` (the `[package]` name, or a `[[bin]]` entry).
- **Flutter** Build and upload from the same release artifact for each platform you wired:
  - Web: `flutter build web --source-maps && hog error-tracking process build/web`. Serve `build/web` with `python3 -m http.server 8000 --directory build/web`; `flutter run -d chrome` skips the upload.
  - Android Dart AOT: `flutter build apk --release --split-debug-info=build/posthog-symbols/android && hog error-tracking upload build/posthog-symbols/android`. Install the built `build/app/outputs/flutter-apk/app-release.apk` on a device or emulator without rebuilding it.
  - iOS Dart AOT: `flutter build ipa --release --split-debug-info=build/posthog-symbols/ios && hog error-tracking upload build/posthog-symbols/ios`. Install the resulting IPA on a physical device without rebuilding it; Flutter release builds do not run on iOS simulators. Add `--include-source` only if source upload is intended.

### Set up CI for automatic uploads

Source maps are only uploaded when the **production build** runs, so the environment that builds and deploys your app needs hog, `posthog.json`, and a way to log in. The whole job is: **find where the production build command actually runs, then give hog a login at that exact spot.** **Only ever edit CI/deploy files that already exist. Never create a new workflow, pipeline, or deploy file.** Wiring the login means modifying the build/deploy config this project already has; it is never license to author new CI. Trace the deploy path before editing anything:

1. Is there a `Dockerfile`? If the build command runs inside it (`RUN <build>`), the build happens in that image's **build stage**.
2. Is there a workflow under `.github/workflows/` or `.depot/workflows/`? Open it and find the step that triggers the build, then follow it to where the build truly executes. It may be:
   - an inline build step (`run: npm run build`) on the runner,
   - a `docker build` / `docker/build-push-action` step (build runs in the image),
   - a `uses: ./.github/actions/...` **local composite action**: open that `action.yml`, because the real build step is one layer down,
   - an `ssh`/deploy step (e.g. `appleboy/ssh-action`) whose `script:` runs the build **on a remote server**.
3. Any other CI config in the repo (`.gitlab-ci.yml`, `.circleci/config.yml`, `Jenkinsfile`, `bitbucket-pipelines.yml`, `azure-pipelines.yml`, …)? Open it and find the job/stage that runs the production build. The principle is identical; apply it with your working knowledge of that provider. The examples below show the pattern to mirror.
4. No `Dockerfile`, no CI config, no build step you can trace? Don't guess. Tell the user what the build needs (see "Untraceable setup" under Examples).

Then pick the login for that spot:

- **The OIDC token**, when hog runs directly on a GitHub Actions, GitLab.com or Depot CI runner. CI stores no key. This is the default.
- **Docker and SSH builds on those providers**: the OIDC token doesn't reach hog inside a `docker build` or on a remote machine. Prefer bringing the build output back to the runner and uploading it there with the OIDC token. A key inside the build is the fallback. The "Docker and SSH builds" tip below lists the trade-offs.
- **A personal API key** in `HOG_PERSONAL_API_KEY`, everywhere else: other CI providers and self-managed GitLab.

#### Tips
- **A deploy file for another package is not license to author one for this one.** In a monorepo especially, finding a workflow that deploys a *sibling* package (e.g. a `deploy-backend.yml`, or a `Dockerfile`/pipeline for another app) does **not** mean you should create a matching `deploy-frontend.yml` (or any new CI file) for the project you're instrumenting. Wire the login only into the existing file that builds *this* project. If this project has no build/deploy config you can open and edit, it is untraceable: make no CI changes and hand the requirement to the user (see "Untraceable setup"). Do **not** invent one.
- **The OIDC token needs three things**: the job's token permission (`permissions: id-token: write` in GitHub Actions and Depot CI, an `id_tokens:` entry named `HOG_ID_TOKEN` on GitLab.com), a committed `posthog.json` with `host` and `projectId`, and a trust policy. A person creates the trust policy: in the repository, logged in, they run `hog ci setup --scope error_tracking:write` and pick which runs may get a token, such as pushes to `main`, and an organization admin approves it in PostHog. You can't approve it. Name it as a follow-up.
- **Only the runs the trust policy allows get a token.** A pull-request build on a policy for pushes to `main` can't log in. Keep the upload's switch off there: set the project ID variable that gates a plugin only on the production event, and give a direct hog step `--no-fail`.
- **`HOG_PERSONAL_API_KEY` wins over the OIDC token.** In a job that uses OIDC, don't set it, and remove any other personal API key variable from that job. Once a run passes with OIDC, the user deletes the old secret.
- **hog has to be on the runner.** A plugin or a `hog` dev dependency brings it with the project's install. Otherwise, add `PostHog/setup-hog@v1` before the build in GitHub Actions, or install it in the job with `curl -fsSL https://releases.posthog.com/hog/install.sh | sh`, which puts it in `~/.local/bin`. Replace any step that installs PostHog's previous CLI.
- Reuse the **exact variable names** from "Write credentials to the env file". The build reads the same names locally and in CI.
- **In CI, credentials travel as environment variables, never as a file.** Do not materialize a `.env` on the runner (e.g. `printf … > .env` before the build), and never copy or un-ignore one into a Docker image. It's redundant, and a secrets file on disk can leak into artifacts, caches, or image layers. A build script that passes `--dotenv-file .env` to hog works unchanged in CI even though `.env` doesn't exist there: real environment variables take precedence over the file, and a missing file is skipped with a warning.
- **Never commit secret values.** Reference credentials by name only: BuildKit secret ids, `${{ secrets.* }}` in GitHub Actions. The personal API key stays out of version control. The project ID and host are not secrets: `posthog.json` holds them.
- Layers stack. A workflow can call a composite action that runs `docker build` against a Dockerfile. Wire **every** layer the key must pass through, from the outer `${{ secrets.* }}` reference down to the secret mount on the build `RUN`.
- **Docker and SSH builds: upload from the runner when you can.** On GitHub Actions, GitLab.com and Depot CI, build as today, bring the build output back to the runner, run `hog error-tracking process` there with the OIDC token, and ship the processed files. See the "keyless" examples. Compared with a key inside the build:
  - Pros:
    - No long-lived key in CI secrets, build arguments or image layers.
    - The OIDC token is short-lived, and only works for this project and the runs the trust policy allows.
    - The upload step is the same as in CI without Docker. hog reads the release from the runner's git variables, so nothing has to be forwarded into the build.
    - hog runs only on the runner, so the image and the server don't need it.
  - Cons:
    - More steps: export the output, process it, then build the image from it (Docker) or copy it back (SSH).
    - The Dockerfile needs a stage that holds only the build output, and the final stage has to copy from that stage.
    - The files you ship must be the processed ones. `process` injects chunk IDs into them, and shipping the unprocessed copy leaves stack traces unresolved.
    - It only works where `hog ci setup` does: GitHub Actions, GitLab.com and Depot CI. Everywhere else, use the key.
    - Over SSH, the output travels to the runner and back, the runner needs SSH access of its own, and the server must not serve the new build until the processed copy is back.
    - A build that uploads through a bundler plugin moves the upload out of the plugin: leave the plugin's switch off in the image and process the exported folder instead.
  Process on the runner, not inside the image. `hog error-tracking inject` runs without a login only when it resolves no release, so an image that injects its own bundles ships them without a release.
- **Docker builds with a key (fallback): mount the key as a BuildKit secret** on the build `RUN`, in the build stage. It exists for that command only and is never written to a layer, in multi-stage and single-stage Dockerfiles alike. Never put the key in `ARG` or `ENV`: `docker history` and `docker inspect` reveal them. hog finds `posthog.json` when the build context includes it; otherwise pass `HOG_PROJECT_ID` and `HOG_HOST` with `ARG`/`ENV`, which is fine for those non-secret values.
- **Composite / reusable actions can't read `secrets`.** Inside a `.github/actions/*/action.yml` only `${{ inputs.* }}` is available. Add an `inputs:` entry for the key, reference `${{ inputs.* }}` there, and pass `${{ secrets.* }}` from the calling workflow's `with:` block. A composite action step that builds on the runner gets the job's OIDC token without any input.
- **Build over SSH with a key (fallback):** the runner's environment and OIDC token don't reach the remote box. Set the key inline immediately before the build command inside the `script:`. `${{ secrets.* }}` is substituted by Actions *before* the script is sent, so the value travels with the script. hog must be installed on that box.
- **The worked examples are exemplars, not an allowlist.** For any provider not shown (CircleCI, Jenkins, Bitbucket, Azure Pipelines, …), apply the same principle with your knowledge of that provider: find the job that runs the production build, expose the key there via the provider's native secret mechanism (CircleCI project env vars / contexts, Jenkins credentials and `withCredentials`, …), and cross the same boundaries the same way: Docker builds still need a secret mount, SSH sessions still need inline vars. These providers have no OIDC login for PostHog yet.
- **Make only the edits the provider actually needs.** Some providers inject project-level variables straight into every job's environment (GitLab CI/CD variables work this way), so an inline build step may need **no functional pipeline change at all** for a key. When that's the conclusion, still add a short comment on the build job naming the required variables and where to create them (see the GitLab example). The requirement must be visible in the repo, not only in your hand-off. Tell the user exactly which variables to create and where.
- You can't create CI secrets or trust policies. Whenever the pipeline reads a credential, tell the user where to add it before their next deploy: GitHub: **Settings → Secrets and variables → Actions**; GitLab: **Settings → CI/CD → Variables**; other providers: their equivalent secret store. For OIDC, give them the `hog ci setup` command instead.

#### Examples
- **GitHub Actions: inline build step (OIDC)** The build runs on the runner. Give the job its OIDC token and set the plugin's switch on production pushes only:
  ```yaml
  jobs:
    build:
      runs-on: ubuntu-latest
      permissions:
        id-token: write # lets hog get an OIDC token for PostHog
        contents: read
      steps:
        - uses: actions/checkout@v6
        - uses: PostHog/setup-hog@v1 # only when the project doesn't install hog itself
        - name: Build
          run: npm run build
          env:
            # The project ID turns the upload on. Only pushes to main may get a token.
            POSTHOG_PROJECT_ID: ${{ github.event_name == 'push' && github.ref == 'refs/heads/main' && '12345' || '' }}
  ```
  Use this project's ID in place of `12345`, and the branch the trust policy names. A `permissions:` block on a job sets every permission it doesn't list to `none`, so keep any the job already lists, and add `contents: read` when the job checks out code. A direct hog step needs no switch: give it `--no-fail`. Then tell the user to run `hog ci setup --scope error_tracking:write` in the repository and to have an organization admin approve it.
- **Depot CI (`.depot/workflows/`)** Same as GitHub Actions: `permissions: id-token: write` on the job. When the repository also has `.github/workflows`, `hog ci setup` needs `--provider depot_ci`.
- **GitHub Actions: `docker build`, keyless (preferred)** Give the build output its own stage, export it to the runner, process it there with the OIDC token, then build the image from the processed files. A build context named after a stage replaces that stage, so the final build copies the runner's files and skips the build stage:
  ```dockerfile
  # syntax=docker/dockerfile:1
  FROM node:22-slim AS build
  WORKDIR /app
  COPY package.json package-lock.json ./
  RUN npm ci
  COPY . .
  RUN npm run build

  # CI replaces this stage with the processed output: --build-context dist=<dir>
  FROM scratch AS dist
  COPY --from=build /app/dist /

  FROM nginx:alpine
  # Leaves out maps that stayed behind when the upload was skipped
  COPY --from=dist --exclude=**/*.map / /usr/share/nginx/html
  ```
  ```yaml
  jobs:
    build:
      runs-on: ubuntu-latest
      permissions:
        id-token: write # lets hog get an OIDC token for PostHog
        contents: read
      steps:
        - uses: actions/checkout@v6
        - uses: docker/setup-buildx-action@v3
        - uses: PostHog/setup-hog@v1
        - name: Export the build output
          uses: docker/build-push-action@v6
          with:
            context: .
            target: dist
            outputs: type=local,dest=dist
        - name: Upload source maps
          run: hog error-tracking process dist --delete-after --no-fail
        - name: Build and push image
          uses: docker/build-push-action@v6
          with:
            context: .
            build-contexts: dist=dist
            push: true
            tags: ${{ steps.meta.outputs.tags }}
  ```
  Keep the existing build step's inputs on the last step, and add the export and upload steps before it. Raw `docker build` runs the same three steps: `docker build --target dist --output type=local,dest=dist .`, then hog, then `docker build --build-context dist=dist -t <tag> .`. A plain local `docker build .` still works, because the `dist` stage falls back to the build stage. Adapt the stage to what the app ships: a Node server copies its build folder from `dist` the same way. Name it as a follow-up to run `hog ci setup --scope error_tracking:write`.
- **GitHub Actions: build over SSH, keyless (preferred)** Keep the remote build, then copy the output to the runner, process it there, and copy it back before the app restarts. Move any restart out of the build script into a step after the copy back. The runner needs SSH access to the server, for example the deploy key loaded with `webfactory/ssh-agent`:
  ```yaml
  - name: Upload source maps from the runner
    run: |
      rsync -a deploy@${{ secrets.DEPLOY_HOST }}:/srv/app/dist/ dist/
      hog error-tracking process dist --delete-after --no-fail
      rsync -a --delete --delete-excluded --exclude='*.map' dist/ deploy@${{ secrets.DEPLOY_HOST }}:/srv/app/dist/
  ```
  The job needs `permissions: id-token: write` and hog on the runner, as in the inline example.
- **GitHub Actions: `docker build` / `docker/build-push-action` (key fallback)** The OIDC token doesn't reach a `docker build`, so this build uploads with a personal API key, mounted as a BuildKit secret on the build `RUN`:
  ```dockerfile
  # syntax=docker/dockerfile:1
  FROM node:22-slim AS build
  WORKDIR /app
  # ...
  RUN --mount=type=secret,id=HOG_PERSONAL_API_KEY,env=HOG_PERSONAL_API_KEY \
      npm run build   # sees the key for this command only
  ```
  In `docker/build-push-action`, pass the key through the `secrets:` input. **Merge into the existing `with:` block, don't add a second step**:
  ```yaml
  - name: Build and push image
    uses: docker/build-push-action@v6
    with:
      context: .
      file: Dockerfile
      push: true
      tags: ${{ steps.meta.outputs.tags }}
      secrets: |
        HOG_PERSONAL_API_KEY=${{ secrets.HOG_PERSONAL_API_KEY }}
  ```
  Raw `docker build` takes `--secret id=HOG_PERSONAL_API_KEY,env=HOG_PERSONAL_API_KEY`. The `env=` attribute on `--mount` needs a current BuildKit, so keep the `# syntax=docker/dockerfile:1` line. On engines too old for it, read the file form instead: `RUN --mount=type=secret,id=HOG_PERSONAL_API_KEY HOG_PERSONAL_API_KEY=$(cat /run/secrets/HOG_PERSONAL_API_KEY) npm run build`. With no CI building the image, tell the user to pass the secret when they build.
- **GitHub Actions: nested/composite action** When the workflow delegates the build with `uses: ./.github/actions/build-and-push`, the `build-push-action` lives in that action's `action.yml`, which can't see `secrets`. Thread the key through as an input. In `.github/actions/build-and-push/action.yml`:
  ```yaml
  inputs:
    hog-personal-api-key:
      required: false
  runs:
    using: composite
    steps:
      - uses: docker/build-push-action@v6
        with:
          # ...existing context/file/push/tags...
          secrets: |
            HOG_PERSONAL_API_KEY=${{ inputs.hog-personal-api-key }}
  ```
  Then pass the secret from the calling workflow's `with:` block:
  ```yaml
  - uses: ./.github/actions/build-and-push
    with:
      # ...existing inputs...
      hog-personal-api-key: ${{ secrets.HOG_PERSONAL_API_KEY }}
  ```
- **GitHub Actions: build over SSH (key fallback)** When a step SSHes into a server and runs the build there (e.g. `appleboy/ssh-action` with `git pull && npm run build`), set the key inline right before the build command inside the `script:`. Mirror however the script already passes runtime vars:
  ```yaml
  - uses: appleboy/ssh-action@v1
    with:
      host: ${{ secrets.DEPLOY_HOST }}
      # ...
      script: |
        cd /srv/app && git pull --ff-only origin main && npm ci
        HOG_PERSONAL_API_KEY="${{ secrets.HOG_PERSONAL_API_KEY }}" \
          npm run build
  ```
- **GitLab.com (`.gitlab-ci.yml`, OIDC)** Give the build job an ID token whose audience is the PostHog host from `posthog.json`. hog reads it from `HOG_ID_TOKEN`:
  ```yaml
  build:
    stage: build
    id_tokens:
      HOG_ID_TOKEN: # lets hog get a PostHog token
        aud: https://us.posthog.com
    script:
      - npm ci
      - npm run build
  ```
  Install hog in the job when the project doesn't bring it. The trust policy presets on GitLab are a protected branch or a protected environment, so a pipeline on an unprotected branch gets no token. A job that builds with `docker build` or over SSH uses the same keyless recipe as the GitHub Actions examples, in its `script:`.
- **Self-managed GitLab (key fallback)** hog's OIDC login only trusts GitLab.com. Project CI/CD variables are injected into every job's environment automatically, so a job that runs the build inline (`script: - npm run build`) needs **no functional YAML change**: no `variables:` block, and do NOT add a script line that writes the variables into a `.env` file (`printf … > .env`, `echo … >> .env`, etc.). The build already sees them as environment variables, which take precedence over any dotenv file. DO leave a comment on the build job so the requirement is visible in the repo, not only in your hand-off:
  ```yaml
  build:
    stage: build
    # PostHog source map upload: this job needs HOG_PERSONAL_API_KEY as a
    # CI/CD variable (Settings → CI/CD → Variables); GitLab injects it into
    # the job automatically. Mark it Masked, and Protected only if this
    # job runs exclusively on protected branches. posthog.json names the
    # host and project.
    script:
      - npm ci
      - npm run build
  ```
  Then tell the user to add that variable in **Settings → CI/CD → Variables** and the next pipeline picks it up. Edits beyond the comment are only needed when a boundary is crossed: a job that runs `docker build` must pass the key as a secret (`--secret id=HOG_PERSONAL_API_KEY,env=HOG_PERSONAL_API_KEY`) into the Dockerfile's build stage (see the Docker example), and a job that builds over SSH must set it inline before the remote build command, exactly like the SSH example above.
- **Other CI providers (CircleCI, Jenkins, Bitbucket, Azure Pipelines, …)** Same recipe, provider-native mechanics: open the pipeline config, find the job that runs the production build, install hog there if the project doesn't, expose `HOG_PERSONAL_API_KEY` to that job via the provider's secret store, and thread it through any Docker/SSH boundary just like the examples above. Recommend a key with only the `error_tracking:write` scope and only this project. Reference credentials by name only, then tell the user each secret to create and exactly where in the provider's UI it goes.
- **Untraceable setup** No `Dockerfile`, no CI config, and no build step you can trace: make no CI changes. Do **not** author a new workflow, pipeline, or deploy file to fill the gap. Tell the user that wherever their production build command runs, it needs hog, the committed `posthog.json`, and a login: the OIDC token after `hog ci setup` on GitHub Actions, GitLab.com and Depot CI, or `HOG_PERSONAL_API_KEY` elsewhere. Otherwise maps won't upload on deploy. If part of the path is still recognisable (e.g. a `Dockerfile` built by an unfamiliar CI), wire the layers you do recognise and tell the user exactly what the remaining layer must pass in (e.g. the `--secret` flag).

### Associate the release with a git commit

hog links the release to a **git commit, branch and repo** so Error Tracking can show which deploy an error came from. It detects that from the CI's git env vars or a local `.git` directory. You never touch the hog invocation itself (it's usually baked into `npm run build` or a bundler plugin); you just make the git context available in the build environment. A `docker build` is where this breaks: it sees **neither** the env vars nor `.git` (the same boundary credentials hit), so the release ends up linked to nothing unless you forward the vars in.

#### Tips
- **Uploading from the runner needs none of this.** With the keyless Docker recipe, hog runs on the runner and reads its git variables itself.
- **Forward GitHub's git env vars into the Docker build** the same way you pass other build settings. Declare each as an `ARG` **and** promote it to `ENV`, because `ARG` alone isn't visible to hog's environment lookup. That's all detection needs: no hog flags, no `.git`.

#### Examples
- **GitHub Actions → docker build** Forward GitHub's git vars into the build stage and hog detects branch, repo and commit:
  ```yaml
  build-args: |
    GITHUB_ACTIONS=true
    GITHUB_SHA=${{ github.sha }}
    GITHUB_REF_NAME=${{ github.ref_name }}
    GITHUB_REPOSITORY=${{ github.repository }}
    GITHUB_SERVER_URL=${{ github.server_url }}
  ```
  Then in the build stage, declare each as `ARG` and re-export it as `ENV` before the build runs.
- **Inline CI build (no Docker)** GitHub Actions already sets these vars on the runner, so detection just works. Nothing to pass.

### Test the local setup

Optionally add a temporary, clearly-labeled affordance that captures one test exception, so you can confirm errors arrive in Error Tracking with a source-resolved stack trace after the next production build. Always remove it afterwards.

#### Tips
- The handler must call the SDK's exception-capture method **directly**. Do **not** `throw`: throwing depends on the global error handler and shows a dev overlay, while a direct capture is deterministic across platforms.
- Pass a single Error (or platform-equivalent throwable). No custom message beyond the Error, no extra properties, no second argument. The Error's stack trace is what gets resolved.
- Use distinctive copy on the trigger (button label / route path) so the resulting event is easy to find in the UI.
- Read any file before editing it and capture its exact contents. After testing, restore every file the affordance touched (the affordance only; leave the upload and credential wiring in place) and re-read to confirm nothing is left behind. Never leave the affordance in place. Even if the test "didn't work", revert first.
- The upload only happens on the *production build*: build, run, trigger the error, then confirm the stack trace in Error Tracking points at real source files, not minified bundle paths.

#### Examples
- **Browser / SPA / SSR (web, react, nextjs, nuxt, angular, vite, webpack, rollup)** Add a button such as "Test PostHog Error Tracking" on the home/root page whose onClick calls `posthog.captureException(new Error("PostHog source maps test"))`.
- **Node.js** Add a temporary route (e.g. `GET /__posthog-test-error`) on the existing server that calls `posthog.captureException(new Error("PostHog source maps test"))` and returns 200. With no HTTP layer, add the capture to the existing entry script where the client is initialised rather than creating a new file. Tell the user the exact command/URL to hit.
- **React Native** Add a visible `Button` on the main screen whose onPress calls `posthog.captureException(new Error("PostHog source maps test"))`. Test flow: the upload only runs on the **Release** build. Use the Release run command from "Identify the build and run commands", launch the app, tap the button. It's an event, not a crash: the app keeps running.
- **Android (Kotlin)** Add a `Button` on the launcher Activity whose onClick handler is exactly:
  ```kotlin
  import com.posthog.PostHog

  PostHog.captureException(Throwable("PostHog source maps test"))
  ```
  Test flow: the upload only runs on the **minified release variant**. Run `./gradlew installRelease` (or Android Studio ▸ Build Variants ▸ release, then Run), launch the app, tap the button. It's an event, not a crash: the app keeps running.
- **iOS (Swift)** `Button` on the root view (SwiftUI) or `UIButton` on the root view controller (UIKit), handler:
  ```swift
  do {
      throw NSError(domain: "PostHogSourceMapTest", code: 1,
                    userInfo: [NSLocalizedDescriptionKey: "Source map upload test error"])
  } catch {
      PostHogSDK.shared.captureException(error)
  }
  ```
  (`capture()` takes an event-name String, not an Error.) Test flow: give the user these steps verbatim. Everything happens in Xcode (no `xcodebuild`): 1) In Xcode: Edit Scheme ▸ Run ▸ Build Configuration ▸ Release, then Run. The Release build uploads dSYMs automatically. 2) Tap the "<your test button label>" button in the app. It's an event, not a crash: no debugger-detach or relaunch steps.
- **Flutter** Add an `ElevatedButton` on the home widget whose onPressed calls `Posthog().captureException(error: Exception("PostHog symbol upload test"), stackTrace: StackTrace.current)`. The arguments are **named**, and `stackTrace` is what the trace resolves against. Give the user a test flow for **every** platform wired. On Android and iOS, install the same release artifact whose `.symbols` files were uploaded; `flutter run --release` rebuilds the app and can change the build identity.
- **Go** Add a temporary route (e.g. `GET /__posthog-test-error`) on the existing server that captures one error and returns 200; with no HTTP layer, add the capture where the client is initialised. The capture is:
  ```go
  client.Enqueue(posthog.NewDefaultException(
      time.Now(), "test_user", "TestError", "PostHog source maps test",
  ))
  ```
  Test flow: the binary you run must be the one whose symbols were uploaded. Use the wired build-and-upload script if one exists; otherwise run both steps explicitly, then run the binary and trigger the capture. It's an event, not a crash: the process keeps running. A rebuild changes the binary's identity, so after any rebuild, re-upload before testing.
- **Rust** Add a temporary route (e.g. `GET /__posthog-test-error`) on the existing server that captures one error and returns 200; with no HTTP layer, add the capture where the client is initialised. The capture is:
  ```rust
  let error = std::io::Error::new(std::io::ErrorKind::Other, "PostHog source maps test");
  client.capture_exception(&error).await.unwrap();
  ```
  Mirror how the project already calls the client: with the blocking client, drop the `.await`. With `default-features = false`, the Rust SDK 1.x.x has no TLS. Add the `tls` feature (`features = ["error-tracking", "tls"]`) if it's missing, and say so in the report. Don't add it on 0.x.x, where it doesn't exist and breaks the build.
  Test flow: the binary you run must be the one whose symbols were uploaded. Use the wired build-and-upload script if one exists; otherwise run both steps explicitly: `cargo build --release && hog error-tracking upload target/release`, then run `./target/release/<binary>` and trigger the capture. It's an event, not a crash: the process keeps running. A rebuild changes the build ID, so after any rebuild, re-upload before testing.

### Verify and hand off

Confirm the upload landed and report what changed.

#### Tips
- Source maps upload during the **production build**. The build must actually run for a symbol set to appear.
- `hog error-tracking process <build output> --dry-run`, or `upload --dry-run`, lists the symbol sets the build would upload with their content hashes, without sending anything.
- Verify in PostHog Error Tracking settings on the **Symbol sets** page: a new symbol set should appear after the build completes.
- When handing off, list the files you edited (paths only), the env-var **key** names you set (never values), whether a test affordance was added and reverted, and the exact build command to run.
- List every follow-up from "Check the SDK and plugin versions", such as "upgrade `<package>` to `<version>` to upload symbols", with the upload step it unlocks.
- If you wired CI, list the pipeline files you changed (`Dockerfile`, workflow, pipeline config) and spell out every manual follow-up: install hog on each build machine that doesn't get it from the project; run `hog ci setup --scope error_tracking:write` in the repository and have an organization admin approve it, for OIDC; create each secret the pipeline reads, in the provider's settings, before the next deploy; delete the previous CLI's key secret once a run passes with hog; or the note that the build path couldn't be traced.

## General tips
- The reference files cover {display_name} platform integrations. Flutter Dart AOT symbol upload follows the `--split-debug-info` and `hog error-tracking upload` steps here.
- Two different credentials, two different jobs: a **login** (`hog auth login`, the CI job's OIDC token, or a personal API key) uploads maps at build time; the **public project token** powers the SDK at runtime. Don't swap them.
- `posthog.json` names the host and project for hog, and is committed. Keys never go in it.
- Keep build artifacts and uploaded maps in sync. Every deploy should inject and upload within the same build so stack traces always resolve.
- Uploaded maps live in PostHog and never need to be served publicly.
- Detect the project's package manager before installing any dependency.
- Read a file (and note its exact contents) immediately before editing it. That is essential for any temporary test code you'll revert afterwards.

## Framework guidelines

{commandments}
