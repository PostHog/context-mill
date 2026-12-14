# Welcome to the PostHog context mill

This repo assembles PostHog context for AI agents and LLMs into [Agent Skills](https://agentskills.io/specification)-compliant packages. Check out `/context` for details. 

**Need output in a different format?** No problem. Let us know in [#team-wizard-and-docs](https://posthog.slack.com/archives/C09GTQY5RLZ), or fire up a PR to augment the `/context` and `/scripts` directories with your preferred transformation.

**Have a skill you want to make sure is maintained and distributed via the wizard?** 

We'd love your pull request!

The context mill gathers up-to-date content from multiple sources, packaging PostHog developer docs, prompts, and working example code into versioned skills which can be shipped anywhere as zip files. 

The PostHog [wizard](https://github.com/PostHog/wizard) downloads skills and menus from the latest release. The [PostHog MCP server](https://github.com/PostHog/posthog/tree/master/services/mcp) fetches the `skills-mcp-resources.zip` bundle and exposes it to any MCP-compatible client as resources.

The context mill is a stopgap. The goal is to retire it once the docs themselves package cleanly into skills. See the [handbook](https://posthog.com/handbook/wizard-and-docs/context-mill).

## Context engine 

![context engine diagram](https://res.cloudinary.com/dmukukwp6/image/upload/q_auto,f_auto/context_engine_29f6d6ddc0.png)

The context mill effectively acts as a context engine, an assembly line for turning disparate PostHog knowledge into something portable, something AI systems can reliably consume. 

You can break its context engineering flow into three main stages.

**1. Context sourcing**: The context mill pulls from the entire PostHog developer docs, with pages delivered from posthog.com as raw Markdown. It also includes curated, hand-crafted prompts and working example apps.

**2. Context assembly**: The context mill transforms and packages the sourced context into zip files and menus, which is meant to be portable and self-contained. We can structure and shape them however we need.

**3. Context delivery**: The context mill creates a versioned GitHub release, mirrored to `context-mill.posthog.com`, which any agent or MCP server can consume as skills or resources.

## Example apps

We've got live, working example code that demonstrates PostHog in action. You can run these yourself to see events flow into your PostHog project.

## Example apps are not production-grade

These are more like model airplanes. They're dramatically simplified to make it easy to see PostHog in action. You shouldn't use these as starter projects or put them into production. The authentication is fake!

But the leanness makes these useful for agent-driven development. Use these as context to help your agent make better integration decisions about PostHog.

Each example has a `posthog.json`, the project file [hog](https://posthog.com/docs/cli), PostHog's CLI, reads. It holds placeholder values (`"projectId": 12345` on US Cloud), so replace them with your own project before you run hog in an example.

```
example-apps/
├── android/                                # Android (Kotlin)
├── angular/                                # Angular
├── astro-hybrid/                           # Astro, hybrid rendering
├── astro-ssr/                              # Astro, server-side rendering
├── astro-static/                           # Astro, static output
├── astro-view-transitions/                 # Astro with View Transitions
├── bun/                                    # Bun (Bun.serve, server-side)
├── django/                                 # Django
├── elixir/                                 # Phoenix (Elixir)
├── expo/                                   # Expo (React Native)
├── fastapi/                                # FastAPI
├── flask/                                  # Flask
├── flutter/                                # Flutter
├── go/                                     # Go (net/http)
├── java-spring-boot/                       # Spring Boot (Java)
├── javascript-node/                        # Node.js (Express, server-side)
├── javascript-web/                         # Plain JavaScript, browser
├── laravel/                                # Laravel
├── next-app-router/                        # Next.js 15 with App Router
├── next-pages-router/                      # Next.js 15 with Pages Router
├── nuxt-3-6/                               # Nuxt 3.6
├── nuxt-4/                                 # Nuxt 4
├── php/                                    # Plain PHP
├── python/                                 # Plain Python
├── react-native/                           # React Native
├── react-react-router-6/                   # React with React Router 6
├── react-react-router-7-data/              # React Router 7, data mode
├── react-react-router-7-declarative/       # React Router 7, declarative mode
├── react-react-router-7-framework/         # React Router 7, framework mode
├── react-tanstack-router-code-based/       # TanStack Router, code-based
├── react-tanstack-router-file-based/       # TanStack Router, file-based
├── react-vite/                             # React with Vite
├── ruby/                                   # Plain Ruby
├── ruby-on-rails/                          # Ruby on Rails
├── rust/                                   # Rust (Axum)
├── sveltekit/                              # SvelteKit
├── swift/                                  # Swift (iOS)
├── swift-xcodegen/                         # Swift with XcodeGen
├── tanstack-start/                         # TanStack Start
├── vue-3/                                  # Vue 3
└── wordpress/                              # WordPress
```

## Build outputs

Run `npm run build` to generate the release artifacts:

| Output | Description |
|--------|-------------|
| `dist/skills/<id>.zip` | Per-skill bundles (SKILL.md + references + shared docs), and one per alias of a renamed skill |
| `dist/skills/manifest.json` | Versioned manifest of every bundled skill and its download URL. It ships inside `skills-mcp-resources.zip`, not as its own release asset |
| `dist/skills/skill-menu.json` | Category groupings and `cliEntries` — the wizard's command lookup table. Each skill entry carries `id`, `name`, `downloadUrl`, `title`, `description` and `tags`. The tags say which projects a skill serves: they add a `key:value` tag for each `match` key, such as `framework:<framework>`, its group and (when set) `default` to the skill's own |
| `dist/skills-mcp-resources.zip` | One bundle of `manifest.json` and every skill ZIP, for the MCP server |

Releases are cut as GitHub releases and mirrored to `context-mill.posthog.com`.
The wizard fetches `skill-menu.json` from the latest release and downloads
the per-skill ZIPs on demand. The MCP server fetches
`skills-mcp-resources.zip`.

### The variant table

`context/skills/integration/config.yaml` is the variant table: one row per
framework variant, and the build turns each row into one pack,
`integration-<variant>.zip`.

| Key | Meaning |
|-----|---------|
| `match` | The trait values the pack is written for, published as `key:value` menu tags. A key is a trait name as the wizard spells it. `framework` is the detection id the row serves, and every `match` names it. `frameworkVariant` is the id the wizard's framework config reports, such as `pages-router`. A row with no `frameworkVariant` serves every value its framework's other rows do not name. A row with no `match` serves no detected framework |
| `default` | Whether the row is its framework's default |
| `docs_urls` | The integration pages, written to `references/` and listed in `SKILL.md` |
| `docs` | Each other product's pages for the variant, written to `references/<product>/`. `SKILL.md` does not list them |
| `gaps` | The products a row has no pages for. The build fails when a row neither lists a product in `products` nor names it here |

Each pack carries a `variant.json` at its root with the row as built: its
`match` keys, its rules file, and each product's pages with their titles.
`integration` is the product for the row's own `docs_urls`.

A row's `docs` are that framework's own pages for a product. Pages a step
shares across every framework are the step skill's `shared_docs`, not a row's.
A run takes its framework's default pack, so a framework's default row lists
the pages a run on that framework reads.

A page is written under the last part of its URL, such as `next-js.md`. When
two pages of one folder share that part, each takes its parent part too:
`error-tracking/installation/python.md` and `libraries/python.md` are written
as `installation-python.md` and `libraries-python.md`. This holds for every
skill's pages. The build fails when two pages of a folder would still be
written under one name, since the second would replace the first.

### Step skills

The orchestrator's step skills live in `context/skills/integration/<step>/`,
one skill per step, and publish as `integration-<step>`. Each is written once,
with one variant named `all`.

Six steps differ by framework: install, init, capture, error tracking, feature
flags and session replay. Each is written once and sets `framework_references`
to the product whose pages complete it. Its `SKILL.md` leaves three
placeholders for the consumer to fill from the framework's pack:

| Placeholder | Filled with |
|-------------|-------------|
| `{framework_name}` | The pack's `displayName`. The build writes it wherever the template or the `description` says `{display_name}` |
| `{framework_docs}`, a line of its own | One line per page of the product, as `variant.json` lists them |
| `{framework_rules}`, a line of its own | The line for the pack's rules file |

The consumer copies those pages and the rules file into the skill's
`references/`. `scripts/lib/skill-composition.js` is the reference for that.

### The resolvability check

The wizard picks a run's skill by menu id or by skill family, a category key
with `/` as `-`. A family pick takes the run's match keys, such as
`framework:nextjs`. It keeps the family's entries that carry a `framework:` tag,
drops any whose `key:value` tag disagrees with the run, and takes the entry
with the most agreeing tags, then the `default` tag, then menu order. A key
the run has no value for never disagrees.

`npm run build` runs that pick over the built `skill-menu.json`, once for every
run the wizard can send. A run is a detected framework, alone or with a value
the wizard can send for each other match key, such as
`frameworkVariant:pages-router`.

- The build fails when a run resolves no skill in a family a run picks from.
  The error names every such family and run.
- The build fails when a wizard task names a skill that is no menu id and no
  family with an entry. The error names every such skill.
- The build warns for each entry of a picked family that no run reaches: it
  has no `framework:` tag, it names a framework the wizard does not detect, it
  names a match key value the wizard does not send, or another entry outranks
  it on every run. The entry is still served by its id.

The families a run picks from are the skills a wizard task names that are no
menu id, and `integration`, the family every run's framework pack comes from.

`scripts/lib/wizard-skill-picks.js` states what the wizard picks with: the
frameworks it detects, the other match keys it sends with each framework's
values, the skills its tasks name and the pack family. Update it when the
wizard adds a framework, a match key or a variant, or a task names another
skill. The check is `scripts/lib/skill-resolvability.js`.

### Manifest structure

The manifest describes the built skills — one resource per skill, with `id`,
`name`, `description`, `tags`, `uri`, and a `downloadUrl` pointing at the
GitHub release asset. A renamed skill also gets one resource per former id,
with `aliasOf` naming the skill; see [Renaming a skill](#renaming-a-skill). Each bundled skill contains a `SKILL.md`, `references/`
step files, and any shared docs pulled from posthog.com at build time.

### Adding a new skill

Add numbered step files to `context/skills/<skill>/references/` using the
convention `<n>-<name>.md` with `next_step:` frontmatter pointing to the next
file. The build script discovers, orders, and bundles them automatically.

### Renaming a skill

Clients ask for a skill by name, and a released client keeps asking for the
name it was built with. To rename a skill group without breaking them, move
its folder and list the old group key under `aliases` in `config.yaml`:

```yaml
# context/skills/instrument-mcp-analytics/config.yaml
aliases: [mcp-analytics]
# context/skills/instrument-session-replay/config.yaml
aliases: [integration/session-replay]
```

Each variant answers to the old id it had: the `all` variant of
`instrument-mcp-analytics` to `mcp-analytics`, the `python` variant to
`mcp-analytics-python`, and `instrument-session-replay` to
`integration-session-replay`. The build:

- Writes the aliases into the skill's `SKILL.md` as `metadata.aliases`.
- Adds a manifest resource for each alias, with the old id, URI and zip, and
  `aliasOf` naming the skill. The PostHog MCP server and `hog` resolve an alias
  to the skill on read and install, and never list or search it. A consumer
  that predates `aliasOf` still finds the old id.
- Gives each alias a menu entry in `skill-menu.json`, under the old group key
  as its category, and a zip of its own. The zip holds the skill with its
  `SKILL.md` named after the alias. The wizard resolves a menu id exactly and
  installs the skill into a folder named after that id, so a wizard that pins
  the old name installs the same files it did before the rename.
- Fails when an alias is already the name of a skill (as built, or as an
  omnibus skill is served), of a skill group, or of another alias.

Aliases add no `cliEntries`, so `wizard skill list` shows only the new name.

## Wizard CLI commands

Skills in this repo declare how they surface as wizard commands via a `cli:`
block in their `config.yaml`. That mechanism — `role`, `parentCommand`,
`command`, flat vs. family — is documented in
[`CONTRIBUTING.md`](CONTRIBUTING.md#how-skills-get-into-the-wizard-cli).

The CLI was overhauled to consolidate commands into a smaller, extensible
surface. If you (or your agent) knew an older command, here's where it went:

| Old command | New command | What changed |
|---|---|---|
| `wizard integrate` | `wizard` (default flow) | Command removed; the default flow runs the integration |
| `wizard events-audit` | `wizard audit events` | Now an `audit`-family subcommand |
| `wizard audit` (single audit) | `wizard audit <subcommand>` | Now a family — see the audit subcommands below |
| `wizard audit-3000` | *removed* | Retired |
| `wizard revenue` | `wizard revenue-analytics` | Renamed (old `revenue` removed) |
| `wizard upload-sourcemaps` | `wizard upload-source-maps` | Renamed; `upload-sourcemaps` still works as an alias |

### Audit subcommands (and the skills behind them)

`audit` is the one family today whose subcommands are skills from this repo:

| Subcommand | Backing skill |
|---|---|
| `wizard audit events` | `audit-events` (the default leaf) |
| `wizard audit all` | `audit` |
| `wizard audit autocapture` | `audit-autocapture` |
| `wizard audit feature-flags` | `audit-feature-flags` |
| `wizard audit identify` | `audit-identify` |
| `wizard audit session-replay` | `audit-session-replay` |
| `wizard audit web-analytics` | *(wizard-native, not a skill in this repo)* |

> **Commands vs. skills:** those audit subcommands **are** skills, promoted to
> commands via `cli: role: command`. A skill with `role: skill` is reachable only
> through `wizard skill <id>`. Same machinery, two surfaces — so
> `wizard audit <subcommand>` picks an audit area, it does **not** take a skill
> name.

> **Commands vs. programs:** `integrate` was the *command*; the program behind it
> is `posthog-integration`, which still exists and powers the default flow. The
> program id is internal — it was never a command you typed.

## Context mill skill owners

Reviews are auto-requested via [`.github/CODEOWNERS`](.github/CODEOWNERS) — the
file is the source of truth; this table just mirrors it for readability. The
[handbook](https://posthog.com/handbook/wizard-and-docs/context-mill#who-owns-which-skill)
explains who owns what. `team-wizard-docs` is the default reviewer and owns the
build; the team-owned skills below route review to their owning team instead.

| Path | Owning team |
|---|---|
| `*` (everything else, including all other skills) | `@PostHog/team-wizard-docs` |
| `context/skills/integration/` | `@PostHog/team-growth` |
| `context/skills/migrate/`, `context/skills/audit*/`, `context/skills/events-audit/` | `@PostHog/team-fde` |
| `context/skills/error-tracking/`, `context/skills/error-tracking-upload-source-maps/`, `context/skills/error-tracking-link-releases/` | `@PostHog/team-error-tracking` |
| `context/skills/revenue-analytics/`, `context/skills/web-analytics/` | `@PostHog/team-web-analytics` |
| `context/skills/data-warehouse-source/`, `context/skills/data-warehouse-destination/` | `@PostHog/team-warehouse-sources` |
| `context/skills/self-driving/` | `@PostHog/team-self-driving` |
| `context/skills/instrument-mcp-analytics/` | `@PostHog/mcp-analytics` |
| `context/skills/metrics/` | `@PostHog/team-apm` |
| `context/skills/replay-vision*/` | `@PostHog/team-replay` |
| `context/skills/ai-observability/`, `context/skills/llm-analytics/` | `@PostHog/team-ai-observability` |

Ownership is by directory. Skills not listed above (`creating-product-tours`,
`feature-flags`, `logs`, `omnibus`, `posthog-best-practices`, `quack`,
`tools-and-features`, `tracing`) fall through the default and are owned by
`team-wizard-docs`. Today CODEOWNERS only auto-requests review — approval is
not a merge gate.

## Security scanning

Before we ship any skills, we run them through [the warlock](https://github.com/PostHog/warlock), PostHog's security scanner for agentic flows. It reads the built skill bundles and looks for prompt-injection attempts and other risky content that could trick an agent downstream. An LLM triage pass then sorts the real threats from the false positives, so we're not chasing noise.

CI runs this automatically on every build and release, so most of the time you don't have to think about it. But if you want to check something locally:

```
pnpm security-scan:skills            # scan all built skill ZIPs (this is what CI runs)
pnpm security-scan path/to/file.md   # scan a specific file
```

Heads up, the skills scan reads from `dist/`, so run `pnpm build` first. If a scan flags something, fix the flagged content before releasing :)
