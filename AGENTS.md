# AGENTS.md — context-mill

Instructions for all agents (and humans) working in this repo. This is the
single source of truth; [`CLAUDE.md`](CLAUDE.md) just points here.

This repo packages PostHog's developer content (docs, prompts, example code)
into [Agent Skills](https://agentskills.io/specification)-compliant skill
packages. The build pipeline emits a versioned manifest plus per-skill ZIPs,
consumed by the PostHog [wizard](https://github.com/PostHog/wizard) and the
PostHog [MCP server](https://github.com/PostHog/posthog/tree/master/services/mcp).

User-facing intro: [README.md](README.md). Contributor handbook:
[CONTRIBUTING.md](CONTRIBUTING.md).

## What lives where

| Concern | Where |
|---|---|
| Skill source content | `context/skills/<name>/` |
| Skill descriptor / CLI role declarations | `context/skills/<name>/config.yaml` |
| Build pipeline | `scripts/lib/` (skill generator, build phases, change router) |
| Build entrypoints | `scripts/build.js` (full) and `scripts/dev-server.js` (partial / watch) |
| What the wizard picks skills with (detected frameworks, match keys, task-named skills) | `scripts/lib/wizard-skill-picks.js`, read by the [resolvability check](README.md#the-resolvability-check) |
| Tests | `scripts/lib/tests/` and `scripts/plugins/tests/` (vitest) |
| Manifest output | `dist/skills/manifest.json`, `dist/skills/skill-menu.json` (CLI entries live under `cliEntries`) |
| Per-skill ZIPs | `dist/skills/<id>.zip` |

## How skills become wizard commands — the `cli:` block

Every skill's `config.yaml` may declare an optional `cli:` block that tells the
wizard whether and how to expose the skill as a CLI command. It's compiled into
`cliEntries` in `dist/skills/skill-menu.json`, which the wizard fetches at
runtime. **Adding or renaming a skill-backed command is a context-mill release —
no wizard code change.** The full schema, the YAML→command mapping, and the
promotion criterion live in
[CONTRIBUTING.md](CONTRIBUTING.md#how-skills-get-into-the-wizard-cli). Quick shape:

```yaml
cli:
  role: command          # command | skill | internal
  parentCommand: audit   # optional — nests this command under another
  command: events        # the user-typed word; required when role is command
```

The parser is `parseCliBlock` in `scripts/lib/skill-generator.js`. It enforces:

- `role` is one of `command`, `skill`, `internal` (default: `skill` if no `cli:` block is set at all)
- `command` and `parentCommand` are kebab-case, 2–20 characters
- Neither field is a yargs reserved word (`help`, `version`, `completion`) or a wizard internal flag (`playground`, `benchmark`, `yara-report`, `local-mcp`, `ci`, `skill`)
- `default` (optional, boolean) marks the leaf `wizard <family>` runs by default (and pre-highlights it in the picker once a family has several)

Failures throw at build time, before drift can ship to the wizard.

**Flat vs. family rule:** a public command is flat when there's only one option
today, a family when the user must pick. Don't pre-create `wizard migrate
<vendor>` while there's only one vendor — restructure to a family when a second
lands. See [CONTRIBUTING.md § Flat vs. family](CONTRIBUTING.md#flat-vs-family--the-convention).

### When you're about to change a `cli:` block

1. Read [CONTRIBUTING.md § Promotion criterion for `role: command`](CONTRIBUTING.md#promotion-criterion-for-role-command).
2. Run `npm test` — the parser's suite (`scripts/lib/tests/cli-block.test.js`) covers every naming-convention case.
3. Run `npm run build` — confirm the entry appears (or disappears) under `cliEntries` in `dist/skills/skill-menu.json` with the values you expect.
4. The wizard resolves new entries under an existing family at runtime, so no wizard release is required. A new top-level command, or wizard-side hooks (custom outro, content blocks, abort cases), need a wizard PR.

## Wizard CLI command mapping (old → new)

The wizard CLI was overhauled. Use the new command names. Old names mostly no
longer exist — only some keep an alias.

| Old command | New command | Status |
|---|---|---|
| `wizard integrate` | `wizard` (default flow) | command removed |
| `wizard events-audit` | `wizard audit events` | moved into `audit` family |
| `wizard audit` (single) | `wizard audit <subcommand>` | now a family — see audit subcommands below |
| `wizard migrate` (single) | `wizard migrate <vendor>` | becomes a family with the wizard's family command — see migrate subcommands below |
| `wizard audit-3000` | *removed* | retired |
| `wizard revenue` | `wizard revenue-analytics` | renamed (old `revenue` removed) |
| `wizard upload-sourcemaps` | `wizard upload-source-maps` | renamed; `upload-sourcemaps` kept as alias |

**Audit subcommands**, backed by skills from this repo:

| Subcommand | Backing skill |
|---|---|
| `wizard audit events` | `audit-events` (default leaf) |
| `wizard audit all` | `audit` |
| `wizard audit autocapture` | `audit-autocapture` |
| `wizard audit feature-flags` | `audit-feature-flags` |
| `wizard audit identify` | `audit-identify` |
| `wizard audit session-replay` | `audit-session-replay` |
| `wizard audit web-analytics` | *(wizard-native, not a skill here)* |

**Migrate subcommands**, published as `cliEntries` with `parentCommand: migrate`. They run once the wizard runs `migrate` as a family. Until then, `wizard migrate` stays a flat command that runs `migrate-statsig`, and the wizard rejects a vendor after it:

| Subcommand | Backing skill |
|---|---|
| `wizard migrate statsig` | `migrate-statsig` |
| `wizard migrate resend` | `migrate-email-resend` |
| `wizard migrate sendgrid` | `migrate-email-sendgrid` |
| `wizard migrate loops` | `migrate-email-loops` |
| `wizard migrate brevo` | `migrate-email-brevo` |
| `wizard migrate mandrill` | `migrate-email-mandrill` |
| `wizard migrate mailjet` | `migrate-email-mailjet` |
| `wizard migrate amazon-ses` | `migrate-email-amazon-ses` |
| `wizard migrate sparkpost` | `migrate-email-sparkpost` |

**Commands vs. skills:** those audit subcommands **are** skills, promoted to
commands via `cli: role: command`. A `role: skill` skill is reachable only via
`wizard skill <id>`. Same machinery, two surfaces — so `wizard audit <subcommand>`
picks an audit area, it does **not** take a skill name.

**Commands vs. programs:** a command is the word a user types; a program is the
internal logic behind it. `posthog-integration` is a *program id, not a command*
— it powers the default flow. Don't reference it as a CLI command.

When you rename a command, update this table. A rename is a breaking change for
users — keep the old name working as an alias only when external callers (users'
scripts) may still use it; when the only caller is one we control, update the
caller instead.

## Commands

```bash
npm install        # Install dependencies
npm test           # vitest run (parsers, expander, plugins, cli block)
npm run build      # Full build: emits dist/skills/<id>.zip + manifests
npm run dev        # Partial-rebuild dev server with watch
```

## Facts Library acceptance

Apply this checklist to all work in `facts-library/`. Surface identification comes first. Keep acceptance incomplete whenever evidence is missing. Preserve the last benchmark separately.

### Start with Track

- [ ] Use an isolated, empty database. Before tracking, exercise the UI, API, MCP, workers and direct write helpers. An untracked domain must reject catalog writes, including surfaces, facts, docs judgments, references and patches. Check that no partial writes, cursor changes or follow-up jobs survive rejection.
- [ ] Click **Track HogQL** in the UI. Use the ordinary product workflow and the weaker model through discovery, access classification, fact extraction, docs binding and local patch drafting. Never seed results, toggle database flags manually, supply expected answers or bypass permissions. Grade with an independent key only after the run.

### Identify customer surfaces

- [ ] Start a fresh unfamiliar domain from its name or folder. Use the same tools and prompts. Expanding a familiar pattern must require only configuration.
- [ ] Search beyond configured registries. Check other entry points, generated names, variants, callers and changes after initialization. Compare the full set to an independent source or runtime observation.
- [ ] Count missing, extra, unresolved and rejected candidates. Unknowns and partial scans block completion. Preserve exclusions with reasons and evidence.
- [ ] Trace user access through roles, plans, flags in both directions, rollout limits and alternate routes. Separate technical reachability from eligibility for public docs. Withhold uncertain and internal claims.
- [ ] Measure false-public decisions, incorrect exclusions and abstentions on fresh inputs. Report retries separately from the first attempt.

### Qualify discovery before a new acceptance run

- [ ] **Protect public output first.** Record reachability and support for customer use separately. Require a current source for support, the applicable access conditions and an explicit review for each surface and dependency. A name, successful query, model score or group approval cannot establish support. Enforce this at approval, reference generation, draft creation and export. Withhold unknowns and invalidate affected outputs on change.
- [ ] **Try to leak a restricted item.** Put a technically queryable internal table, a staff function, an uncertain peer and an inverted flag in an otherwise eligible group. Exercise individual and bulk decisions, direct tools, stale approvals and retries. Require zero restricted or unverified items in public copy, patches and briefs. Include a supported positive control.
- [ ] **Measure what the model adds.** Apply deterministic checks first. Send only unresolved questions with caller, generator and access evidence. Compare production rules alone and the proposed workflow on identical inputs. Include all-public and hints-only baselines for scoring only. Split by hint availability and access class. Report wrong public decisions, withheld public items, incorrect gates, abstentions, failures, calls, cost and review time. Define acceptable safety, coverage and cost before the run. Never default to public.
- [ ] **Test beyond the configured roots.** Derive the expected population independently before inspecting scan output. Include generated names, tables, alternate routes and UI controls in an unseen domain. Test moves, changed line ranges, stale hashes and new roots. Count missing and extra entries. Distinguish absent listings, untested cases and attempted queries that failed.
- [ ] **Keep evaluation independent.** Have a separate reviewer define labels, access cases and scoring criteria before the run. Anchor their hashes outside the runner. Deny the worker access to grading files, prior audit artifacts, memory and privileged tools. Test denial. Send only allowlisted, verified public inputs. Use synthetic secrets to test rejection. Keep prior cases for regression and use fresh inputs to measure generalization.
- [ ] **Make the run auditable.** Capture the empty state, UI action, build, returned model identity, raw responses and job lineage with independently checkable receipts. Preserve original failures and score before any intervention. Separate operator choices, retries and earlier probes. Verify the packaged hashes from a clean extraction and have another reviewer check correctness against product behavior. Record reviewer time and backlog for the whole population.

### Prove and maintain each claim

- [ ] Bind each behavior to its parent and exact source quotes at a fixed commit.
- [ ] Judge all hits in the scoped docs search. A bare mention or zero results alone cannot establish coverage or a gap.
- [ ] Record the method, date, setup, steps and observed evidence. Distinguish unproven, code-supported, independent review and reproduced. Request independent checks for conditional behavior.
- [ ] Exercise edits, moves, removals, interrupted scans and per-domain replay. Keep stale or contested evidence out of drafts.
- [ ] Deliberately break bindings and access conditions. Keep a regression for each failure.

### Check the writer's workflow

- [ ] Keep proposals separate from the grouped Catalog. Walk through the UI from surface to evidence to fix. Test with an uncoached writer.
- [ ] Inspect all public text for internal details. Check each edit with `git apply --check` at the pinned docs commit. Keep fixes local until explicitly authorized to publish.
- [ ] Run type checks, build and tests. Keep code small and changes reviewable. Describe the user problem, approach, evidence and limits in the PR body.
- [ ] Report what passed, what remains open and the exact denominators. Never substitute a preloaded benchmark, a synthetic role or a unit test for the requested end-to-end run.

### Run judgments through Pi

Use the Pi Agent SDK for every model judgment, including acceptance. Expose one strict, read-only submission tool. End the turn on that submission. Check the provider's returned identity and original arguments before accepting any result. Reject missing, truncated, malformed, repaired, duplicate or unexpected calls, free text, mismatched identifiers and incomplete index coverage. Never fall back to a direct model call, a second turn or an unverified runtime. Keep retries separate from the frozen first pass.

### Release blockers for the product run

Use Sonnet or stronger for the product, all acceptance runs and the weaker-agent baseline. Verify the returned identity on every response. No silent fallback, unrecognized model or unverified response qualifies. Keep local benchmark transports, model artifacts and below-floor references out of Git, patches, PR text, screenshots and comments. Check the entire diff and all PR text before publishing.

1. Keep the grading key inaccessible to the worker. Freeze the weaker agent's entire output, including abstentions and failures, before grading. Report first-pass scores separately from retries and human decisions.
2. Begin with an empty database and click Track. Prove that the actual product worker created the facts. Never inject claims, job IDs, success states or answers through scripts, direct SQL, manual tools or a special test path. Record each stage's job and input version.
3. Require the worker to find and assess its own passages, including multiline context and contradictions where the missing name is absent. Check hourly rounding as a regression. Never supply handpicked search terms, excerpts, verdicts, expected counts or case-specific production branches.
4. Require the product to generate each draft and brief from current eligible evidence and link it to the real worker job. No prewritten patches, suggested replacements or manually settled drafts count toward acceptance.
5. Treat unknown evidence requirements and conditional claims as requiring reproduction. Keep drafts blocked until a distinct, independent reviewer supplies current evidence. Never self-verify, switch identities to create apparent independence, or mark a draft ready before verification.

Report the empty state, Track action, job lineage, frozen outputs, separate scores and failures. Mark missing proof incomplete. An imported benchmark can supply test cases only.

## Repository conventions

- Skill content lives in markdown, never in JS/TS. The build pipeline reads YAML configs and stitches markdown together; it doesn't generate prose.
- The `cli:` block is the **single source of truth** for the wizard's command surface for any skill. Don't duplicate command names in the wizard repo; they're derived from the manifest.
- `additionalProperties: false` is set on the JSON Schema — adding a new field to the manifest shape is a coordinated change (bump the schema, bump consumer types in the wizard). See [PostHog/wizard AGENTS.md](https://github.com/PostHog/wizard/blob/main/AGENTS.md) for the wizard-side contract.

## Companion projects

- **[wizard](https://github.com/PostHog/wizard)** — the CLI that reads `skill-menu.json` from the latest release at run time and turns each `role: command` entry into a command.
- **[warlock](https://github.com/PostHog/warlock)** — the security scanner used by the wizard. Unrelated to skill content but lives alongside in the same engineering scope.
