# Set up PostHog Replay vision

Use this skill to set up **Replay vision** for a user's product: make sure session replay is actually recording, then create vision scanners tailored to this product's key flows. A scanner is an LLM that watches one session recording at a time and writes an observation - a score, a tag, or a summary - and every observation lands as a queryable PostHog event.

The run has two halves, and both matter:

1. **Recordings must flow.** Scanners only see what session replay records, so the server-side recording toggle must be on and the client init must not cancel it.
2. **Scanners must be tailored.** You are the only actor that has read this repo. A scanner scoped to *this* product's completion flow is worth ten generic ones.

The mechanics live in dedicated step skills - install each one with `install_skill` when its step begins, and follow it:

| skill id | owns |
| --- | --- |
| `integration-session-replay` | making session replay record (both halves) |
| `replay-vision-scanners-core` | scanner create/update mechanics, sizing, collisions, security ground rules |
| `replay-vision-scanner-problems` | the problems monitor brief |
| `replay-vision-scanner-flow-outcome` | the key flow outcome classifier brief |
| `replay-vision-scanner-session-summaries` | the summary scanner brief |

### Abort cases

If anything blocks the whole run, **always** emit exactly one `[ABORT] <reason>` line and stop - never halt silently. Use one of:

- `[ABORT] replay vision not available for this project` - every scanner endpoint 404s (see STEP 3).
- `[ABORT] <short specific reason>` - anything else that blocks the run. Keep it short and specific.

A missing single tool, a 403 on one call, or an org near its quota are **not** aborts - they are recorded follow-ups (see the steps).

## Instructions

Follow these steps IN ORDER.

### STEP 1: Read the project and the repo

Emit `[STATUS] Reading project state`.

- From the project state / MCP tools, note: is session replay recording on, does the project have recordings, and what scanners already exist (`vision-scanners-list` via the PostHog `exec` tool).
- From the repo: is PostHog integrated (`posthog-js` / `@posthog/next` / a server SDK in the dependency manifests, a snippet, or events in the project state)? **If it is not, do not stop** - install and initialize the SDK first, following the `integration-install` and `integration-init` skills (install each with `install_skill`). The minimal SDK footprint they leave behind is enough for recordings to flow; skip identify, capture, and dashboards - this run sets up Replay vision, not the full integration.
- Find the `posthog.init(...)` call or `<PostHogProvider>` / `<ClientPostHogProvider>` mount if this is a web app, and identify **this product's key completion flow** - checkout, signup, booking, publish, whatever this product's "done" is - by reading router files and page/route directories. Never guess at `/checkout` if this app calls it `/booking`.

### STEP 2: Make sure session replay records

Emit `[STATUS] Enabling session replay`.

Install and follow `integration-session-replay`. Pure backend or mobile app with no web surface: nothing records browser sessions here. Say so, record it as a follow-up, and continue - scanner creation may still be skipped in STEP 4 for the same reason.

The replay setting is **on** when `products-enable` succeeds. When the tool is missing or rejected for permission, read the real setting with `project-get` (`session_recording_opt_in`): `true` is **on**, `false` is **off** (only a project admin can turn it on), and a failed read is **unknown**. Never call it off without reading `false`. Continue to the client half in every case.

Then note these facts for STEP 5:

- The replay setting: on, off, or unknown.
- Whether this run changed code, and which files to deploy. Leave out env files and anything gitignored. When the init reads the project key or host from environment variables, name them, never their values: a deploy records nothing until they are set in production.
- **Recordings**: every recording in the last 30 days, with `execute-sql`: `SELECT uniq(session_id) AS recordings FROM session_replay_events WHERE start_time >= now() - INTERVAL 30 DAY`. "Unknown" if it fails.
- **Scannable sessions**: `vision-scanners-estimate` with no `query`, read `matched_sessions_in_window` and `window_days`. It counts only sessions long enough to scan, so it can read 0 on a site with short visits. "Unknown" if it fails.

Changed code records nothing until the user deploys it.

### STEP 3: Load the scanner mechanics and size before you ship

Emit `[STATUS] Preparing scanners`.

Install and follow `replay-vision-scanners-core`. It owns loading the authoritative `creating-replay-vision-scanners` skill, the size-before-you-ship credit gut-check, the endpoint-availability fallbacks, and the collision and security ground rules that apply to every scanner.

### STEP 4: Create the scanners

Emit `[STATUS] Creating scanners`.

Create three scanners, one brief each, in this order:

1. `replay-vision-scanner-problems` - the problems monitor: breakage and getting stuck.
2. `replay-vision-scanner-flow-outcome` - the key flow outcome classifier.
3. `replay-vision-scanner-session-summaries` - the summarizer.

Install each skill, fill the blanks its brief names from the repo, and create with `vision-scanners-create` - `replay-vision-scanners-core` owns what is locked and how re-runs match. Reuse STEP 1's scanner inventory for the re-run check instead of listing again. Don't invent extra scanners.

Per-scanner notes:

- **Pick the volume tier first**, as `replay-vision-scanners-core` says. With no scannable sessions yet (no recordings, or only recordings too short to scan) or low volume, every scanner watches all sessions with no filters and is `free_only`, sized to its share of the free credits left (`free_only_monthly_credits_left`). With high volume, each brief's targeted query applies with `free_only` off, written as the pages appear in real recordings and checked against real sessions before you create it. On a re-run, read the earlier tier from `free_only`, keep any `credit_limit`, keep the query and rate unless the tier changed, and never change `free_only` from false to true.
- **No identifiable completion flow, or the flow's pages match no real session**: scanner 1 falls back to the handful of highest-traffic paths on high volume, and scanner 2 is skipped, never widened. Record why.
- **Not a web app**: keep the scanners only if the product has any recorded web sessions at all. Skipping all three on a pure backend project is a correct outcome - record why.
- Any failure on one scanner: handle it as `replay-vision-scanners-core` says, record the follow-up, and continue with the next. One failure never stops the step.

### STEP 5: Report and hand off

Emit `[STATUS] Wrapping up`.

Write the report to `./posthog-replay-vision-report.md` (the wizard shows this file at the end of the run), then summarize it for the user. Open with what still blocks the first observation, before anything else:

- **Session replay is off**: lead with it as an error, not a follow-up - no scanner runs until a project admin turns on "Record user sessions" under Settings → Session replay.
- **The replay setting is unknown**: don't call it off. Ask the user to check "Record user sessions" under Settings → Session replay.
- **This run changed code**: lead with "Deploy this change: session replay only records from code your users run, so your scanners start when the first recording arrives." Name the files to deploy (never an env file or anything gitignored) and the env vars to set in production. When replay is also off, list this second, after the error.
- **Nothing changed, but the project has no recordings yet**: don't ask for a deploy. Say the scanners start with the first recording, and that if people already use the app, the version they run may not include the PostHog SDK yet.

Say the scanners cost nothing until recordings arrive only when the recordings count is 0 or unknown; when recordings exist, they start scanning, and spending, right away. Say session replay is recording only when the project already has recordings. Then cover, briefly and concretely:

- Each scanner created or updated: its name, what it watches, its query scope, and its estimated monthly credit spend.
- Anything skipped or deferred, with the reason.
- Where results appear: the Replay vision page in PostHog, with the first observations arriving as new recordings complete.
