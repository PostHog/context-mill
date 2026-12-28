# Link releases to PostHog Error Tracking for {display_name}

This skill links every exception a {display_name} app sends to the release that produced it. {display_name} runs its source directly, so there are no source maps to upload and stack traces are already readable. What is missing is the release: which deploy, version, and commit the error came from.

The mechanism has two halves. The production deploy **resolves** a release (finds or creates it in PostHog) and gets back its ID. The deployed app then starts with that ID in its `POSTHOG_RELEASE_ID` environment variable, and the SDK sends it as `$release_id` on every event. The SDK reads the variable **once, when the PostHog client is created**, and treats an unset or blank value as "no release".

## Reference files

{references}

The {display_name} reference is the source of truth for the minimum SDK version, the GitHub Actions step, and the CLI command. When this page and the reference disagree, follow the reference.

## Steps

The stages of linking releases, in order. Each step has a short overview, gotchas under **Tips**, and per-setup notes under **Examples**.

### Update the SDK

Release linking needs a recent SDK. Older versions ignore `POSTHOG_RELEASE_ID` without an error. Minimum versions: `posthog` 7.59.0 (Python), `posthog-ruby` 3.25.0 (Ruby), `posthog/posthog-php` 4.14.0 (PHP).

#### Tips
- Read the version the project actually resolves: the lockfile (`poetry.lock`, `uv.lock`, `Pipfile.lock`, `Gemfile.lock`, `composer.lock`) or an exact pin in `requirements*.txt`. The manifest's range alone does not tell you what is installed.
- Already at or above the minimum: change nothing.
- Below the minimum within the same major version: raise the manifest constraint to the minimum, then refresh the lock for **that one package** with the project's own tool (examples below). Never regenerate the whole lock.
- Below the minimum in an **older major version**, in an app that already called the SDK before this change: do not upgrade. A major upgrade can change APIs that existing code calls. Name it as a manual follow-up with the target version.
- The SDK was added in this same run (the install handoff says so): no existing code depends on the old version, so raise it straight to the minimum, across a major version too.
- When the tool that refreshes the lock is missing, or the refresh fails for a reason in the environment (no network, no interpreter), keep the raised constraint and name the lock refresh as a manual follow-up. A constraint that the lock does not satisfy fails the next install loudly, and that is better than a release ID that is ignored without an error.
- **Never lower the SDK below the minimum to make a local install pass.** The production runtime decides what installs: the base image in the `Dockerfile`, the CI image, `.python-version`, `runtime.txt`, the `ruby` line in the `Gemfile`, the `php` requirement in `composer.json`. A local interpreter that is older than that runtime (for example, Python 3.9 on the laptop while the image runs 3.12; `posthog` 7.x needs Python 3.10 or later) is the local environment's gap. Keep the minimum, and name the local interpreter upgrade as a manual follow-up. Only when the **production** runtime is too old for the minimum version, leave the version as it is and name the runtime upgrade as the follow-up.

#### Examples
- **pip + `requirements.txt`**: set `posthog>=7.59.0` (or raise an exact pin to at least `7.59.0`). No lock to refresh.
- **Poetry / uv / Pipenv**: raise the constraint in `pyproject.toml` / `Pipfile`, then `poetry update posthog`, `uv lock --upgrade-package posthog`, or `pipenv update posthog`.
- **Bundler**: raise the constraint in the `Gemfile` if it has one (`gem "posthog-ruby", ">= 3.25.0"`), then `bundle update posthog-ruby`. On Rails, `posthog-rails` pins one exact `posthog-ruby` version, so update both in one command: `bundle update posthog-rails posthog-ruby`.
- **Composer**: `composer require "posthog/posthog-php:^4.14" --no-interaction`. It updates `composer.json` and refreshes only that package in `composer.lock`.

### Find the production deploy

Resolve the release only where the app is **deployed to production**. Resolving creates the release when it does not exist yet, so a step that runs on pull requests, preview builds, test jobs, or local development makes a release for every branch. **Only edit CI and deploy files that already exist.** Never create a new workflow, pipeline, or deploy script. Trace the path first:

1. Open every CI config in the repo (`.github/workflows/*`, `.gitlab-ci.yml`, `.circleci/config.yml`, `Jenkinsfile`, `bitbucket-pipelines.yml`, `azure-pipelines.yml`, …) and find the job that deploys to production. It is usually gated on the default branch, a tag, a release event, or a manual dispatch, and it runs the deploy command: `docker push` + a rollout, an SSH deploy, `kamal deploy`, `fly deploy`, a PaaS CLI, or a deploy script.
2. Follow that job to where the app **process** starts: a `Dockerfile`, a compose file, a systemd unit, a PHP-FPM pool config, a `Procfile`, a platform config. This is where the ID must arrive (see "Give the release ID to the running app").
3. No CI config and no deploy path you can trace: make no CI changes. Hand the requirement to the user (see "Untraceable setup").

#### Tips
- Leave test, lint, and pull-request jobs alone, even when they build the same image. When one workflow both tests pull requests and deploys `main`, put the resolve step in the deploy job only. If the deploy job itself also runs on pull requests, add a condition to the resolve step so it runs only for the production event.
- Several jobs deploy the same commit (a matrix, or separate web and worker jobs)? Resolve the release **once**, in one job, and pass its ID to the others through job outputs. Two jobs that resolve the same new release at the same time can both try to create it, and one of them then fails.
- A workflow that already uploads source maps (for example, a JavaScript frontend in the same repo) uses the repository name and commit SHA for its release by default, and so does the resolve step. Keep the defaults and both steps link to one release. Set `release-name` / `release-version` only when the source map upload sets custom ones, and then set the same values.

### Resolve the release in CI

The resolve step runs hog, PostHog's command line, with `hog error-tracking release`. It reads the repository name and commit from the CI run or from Git, names the release after the repository, and uses the commit SHA as the version. It needs a login with the `error_tracking:write` scope and the project to resolve in.

hog logs in from CI one of two ways:

- **The job's OIDC token**, on GitHub Actions, GitLab.com and Depot CI. CI stores no key. A person runs `hog ci setup --scope error_tracking:write` once in the repository and picks which runs may get a token, such as pushes to `main` or deploys to the `production` environment, and an organization admin approves it in PostHog. This is the default.
- **A personal API key** in `HOG_PERSONAL_API_KEY`, on every other provider, self-managed GitLab included. When the app is built in Docker or deployed over SSH, resolve on the runner with the OIDC token and pass the ID in, as below, rather than sending a key into the build or the server.

When the deploy already resolves the release with PostHog's previous CLI, or with `PostHog/resolve-release@v1`, move that step to hog as below. The [migration guide](https://posthog.com/docs/cli/migrating.md) maps the commands and variables.

#### Tips
- Write a `posthog.json` at the repository root (or next to this app, in a monorepo) with the PostHog app host and the project ID, and commit it. hog and the `PostHog/resolve-release` action read the project from it, so CI needs no project variable. It never holds a key:
  ```json
  {
    "$schema": "https://raw.githubusercontent.com/PostHog/posthog/master/hog/posthog.schema.json",
    "host": "https://us.posthog.com",
    "projectId": 12345
  }
  ```
  Use the host and project ID from your project context. The host is the app host (`https://us.posthog.com`, `https://eu.posthog.com`, or a self-hosted URL), never the `*.i.posthog.com` ingestion host. When the file exists, set those two keys and keep the rest.
- You cannot create CI secrets or trust policies. Reference secrets by name, and name `hog ci setup` as a follow-up. The user does both after the run.
- The trust policy decides which runs get a token. Put the resolve step where the policy matches: a deploy job that runs on pushes to the default branch matches `--preset branch_push=main`, and a job with `environment: production` matches `--preset environment=production`. Say which one fits in your handoff.
- In a job that uses OIDC, don't set `HOG_PERSONAL_API_KEY`: it wins over the token. Remove any other personal API key variable from that job. The user deletes that secret once a deploy passes.
- The host: a CI job's OIDC login reads `host` from `posthog.json` only when it is PostHog Cloud. A self-hosted instance also needs `HOG_HOST` in the job (or the action's `host` input). With a personal API key, set `HOG_HOST` next to the key unless the host is US Cloud. The host is not a secret, so write it as a literal.
- A deploy must never fail because PostHog is unreachable, the trust policy is not approved yet, or a secret is not created yet. On GitHub Actions, add `continue-on-error: true` and `timeout-minutes: 5` to the resolve step. With hog in a script, let a failed resolve produce an empty ID. The SDK treats an empty `POSTHOG_RELEASE_ID` as unset.
- Never write a key value into a file. Secrets stay in the CI provider's secret store.

#### Examples
- **GitHub Actions**: add the `PostHog/resolve-release@v2` action to the deploy job, **before** the step that ships the app, give the job its OIDC token, and read the action's `release-id` output where the ID has to go:
  ```yaml
  deploy:
    permissions:
      id-token: write # lets hog get an OIDC token for PostHog
      contents: read
    steps:
      - uses: actions/checkout@v6 # for posthog.json
      - name: Resolve PostHog release
        id: posthog-release
        uses: PostHog/resolve-release@v2
        continue-on-error: true
        timeout-minutes: 5
        with:
          hog-version: 1
  ```
  A `permissions:` block on a job sets every permission it doesn't list to `none`, so keep any the job already lists. The action installs a checksum-verified hog and puts it on `PATH`. Without a checkout or a `posthog.json`, pass `project-id` (and `host` when it is not US Cloud) as inputs. Its output is `${{ steps.posthog-release.outputs.release-id }}`. A pull request from a fork gets no OIDC token: the action warns, leaves the output empty, and passes.
- **GitHub Actions, several deploy jobs**: resolve in one job, expose it as a job output (`outputs: release-id: ${{ steps.posthog-release.outputs.release-id }}`), add `needs: <that job>` to the others, and read `${{ needs.<that job>.outputs.release-id }}` there. Only the resolving job needs `id-token: write`.
- **Depot CI (`.depot/workflows/`)**: Depot CI runs GitHub Actions workflows, so use the same step and `permissions: id-token: write`. When the repository also has `.github/workflows`, the follow-up is `hog ci setup --provider depot_ci --scope error_tracking:write`.
- **GitLab.com**: give the deploy job an ID token whose audience is the PostHog host, install hog, and run the resolve from a checkout of the repository (GitLab checks it out by default):
  ```yaml
  deploy:
    stage: deploy
    id_tokens:
      HOG_ID_TOKEN: # lets hog get a PostHog token
        aud: https://us.posthog.com
    script:
      - curl -fsSL https://releases.posthog.com/hog/install.sh | sh
      - export PATH="$HOME/.local/bin:$PATH"
      - export POSTHOG_RELEASE_ID="$(hog error-tracking release -o text || true)"
      - ./deploy.sh   # must hand POSTHOG_RELEASE_ID to the app; see the next step
  ```
  `-o text` prints only the release ID. Use the host from `posthog.json` as `aud`. On GitLab, the trust policy covers a protected branch or a protected environment, so the job must run on one. Use `npm install -g hog` instead of the install script when the job image already ships Node. The install script needs `curl`; on a slim image without it, install it in the same job with the image's package manager. On Alpine, hog also needs `libstdc++` and `libgcc`.
- **Self-managed GitLab, CircleCI, Jenkins, Bitbucket, and other providers**: these have no OIDC login for PostHog yet, so the job uses a personal API key. Install hog and run `hog error-tracking release -o text` the same way as the GitLab.com example, without `id_tokens`. hog reads `HOG_PERSONAL_API_KEY` from the job's environment, and the project from `posthog.json`. Expose the key through the provider's secret store (GitLab: **Settings → CI/CD → Variables**, injected into every job automatically) and leave a comment on the job naming it:
  ```yaml
  deploy:
    stage: deploy
    # PostHog release linking: this job needs HOG_PERSONAL_API_KEY (masked) as a
    # CI/CD variable (Settings → CI/CD → Variables). posthog.json names the project.
    script:
      - curl -fsSL https://releases.posthog.com/hog/install.sh | sh
      - export PATH="$HOME/.local/bin:$PATH"
      - export POSTHOG_RELEASE_ID="$(hog error-tracking release -o text || true)"
      - ./deploy.sh
  ```
  Recommend a key with only the `error_tracking:write` scope and only this project. Set `HOG_HOST` in the job's `variables:` only when the PostHog app URL is not US Cloud.

### Give the release ID to the running app

This is where release linking usually fails without an error. The ID must be in the environment of **the process that creates the PostHog client**, and that process is rarely the CI step that resolved the release. The environment does not cross a `docker build`, an SSH session, or a process manager on its own. At every boundary between the CI step and the app process, pass the value on explicitly. Pass it the same way the deploy already passes the app's other runtime variables.

#### Tips
- The release ID is **not** a secret. You can bake it into an image with `ARG` + `ENV`, write it into a unit or env file on the server, or pass it on a command line.
- Docker: bake it into the **runtime (final) stage**, because the running container reads it. This is the opposite of source-map credentials, which belong in the build stage. A value set only in a build stage never reaches the running container.
- The same boundary has names too: while you are in the start step, check that the variables the app's PostHog init reads (its token and host) also reach the process by the same names. If the start step passes the app's other variables by hand and leaves those out, add them the same way and name any new secret in your handoff.
- PHP-FPM removes environment variables from its workers by default (`clear_env = yes`). When the repo ships a pool config, check its `clear_env`. If it is `yes` or not set, add `env[POSTHOG_RELEASE_ID] = $POSTHOG_RELEASE_ID` to that pool (the master process must have the variable, for example from the container's `ENV`). The official `php:*-fpm` Docker images set `clear_env = no` in `docker.conf`, so a stock image passes the container's environment through. A repo config that sets `clear_env` again overrides that.
- Laravel with `php artisan config:cache` does not load `.env` at runtime. A value written only to the server's `.env` file never reaches `getenv()`, which is how the SDK reads it. The ID must be a real process environment variable: a container `ENV`, the FPM pool `env[...]`, or the service environment.
- A long-running server (gunicorn, uWSGI, Puma, Unicorn, PHP-FPM) gives workers the master process's environment at start. Put the ID where the service manager reads it, then restart the service so the new value takes effect. A graceful reload does not re-read the service environment.
- Leave the ID out of `.env`, `.env.example`, and every local config. Local runs send no release ID, and that is the correct behavior.

#### Examples
- **CI builds a Docker image**: pass the ID as a build argument and declare it in the final stage:
  ```yaml
  - name: Build and push image
    uses: docker/build-push-action@v6
    with:
      # ...existing context/push/tags...
      build-args: |
        POSTHOG_RELEASE_ID=${{ steps.posthog-release.outputs.release-id }}
  ```
  ```dockerfile
  # Final stage: the running container reads it when the PostHog client is created.
  ARG POSTHOG_RELEASE_ID
  ENV POSTHOG_RELEASE_ID=$POSTHOG_RELEASE_ID
  ```
  Merge into the existing `build-args:` / `with:` block. Do not add a second build step. With raw `docker build`, add `--build-arg POSTHOG_RELEASE_ID="$POSTHOG_RELEASE_ID"`.
- **CI starts the container** (`docker run` / `docker compose up` in the deploy script, often over SSH): pass it with the other runtime variables: `-e POSTHOG_RELEASE_ID="${{ steps.posthog-release.outputs.release-id }}"`, or an `environment:` entry in the compose file that reads `${POSTHOG_RELEASE_ID}` from the shell that runs compose.
- **SSH deploy that starts the process inline** (`nohup gunicorn …`, `bundle exec puma -d`): set it inline on that command, exactly like the variables already passed there. Actions substitutes `${{ … }}` before it sends the script:
  ```yaml
  script: |
    cd /srv/app
    POSTHOG_RELEASE_ID="${{ steps.posthog-release.outputs.release-id }}" \
      nohup gunicorn app:app > app.log 2>&1 &
  ```
- **SSH deploy that restarts a service** (systemd, supervisord): the SSH session's environment never reaches the service. Write the value into the file the unit already reads (its `EnvironmentFile=`), replace the old line rather than appending another, and restart the service. If the repo ships the unit or its env file template, add `POSTHOG_RELEASE_ID` there too.
- **PHP-FPM pool config in the repo**:
  ```ini
  ; Pass the release ID from the master process to the workers.
  env[POSTHOG_RELEASE_ID] = $POSTHOG_RELEASE_ID
  ```
- **Platforms** (Fly.io, Render, Heroku, Kamal, Kubernetes): use the platform's per-deploy environment mechanism: `fly deploy --env POSTHOG_RELEASE_ID=…`, a Kamal `env.clear` entry filled from the deploy environment, a Kubernetes `env:` entry set by the rollout (`kubectl set env` / Helm `--set`). If the platform only takes environment variables from its dashboard, you cannot set a per-deploy value. Name that as a manual follow-up.

### Leave local development alone

Release linking is a **production-deploy concern only**. Local runs, tests, and preview builds send no release ID, and that is correct.

#### Tips
- Do not edit local run scripts, `Makefile` targets, `Procfile.dev`, `bin/dev`, `docker-compose.yml` files used for development, or test configuration.
- Do not add `POSTHOG_RELEASE_ID` or the hog credentials (`HOG_PERSONAL_API_KEY`) to `.env` or `.env.example`, and do not ask for a personal API key. Nothing runs locally that uses them. `posthog.json` holds no credentials, so writing it is fine.
- Do not install hog locally for this, and do not run `hog error-tracking release` yourself. Running it creates a real release.
- Do not run `hog ci setup` yourself. It asks an organization admin to trust the repository, and the user picks which runs to trust.

### Verify and hand off

You cannot run the deploy. Check the path by reading it, then report what the user still owes.

#### Tips
- Walk the path once more, from the resolve step to the process that creates the client. Check that every hop passes the value on, and that the name is exactly `POSTHOG_RELEASE_ID` at the end.
- In your handoff, list the files you changed (paths only), the SDK version before and after, and the traced deploy path, hop by hop.
- With OIDC (GitHub Actions, GitLab.com, Depot CI), list the trust policy follow-up: in the repository, logged in with `hog auth login`, run `hog ci setup --scope error_tracking:write` with the preset that matches the deploy job (for example `--preset branch_push=main` or `--preset environment=production`), then an organization admin approves the request in PostHog. When the repo had a key secret for the previous CLI, say to delete it once a deploy passes with hog.
- With a personal API key (other providers), list every secret and variable the user must create, with its exact name and where it goes: secret `HOG_PERSONAL_API_KEY` in the provider's secret store (GitLab: **Settings → CI/CD → Variables**), plus `HOG_HOST` when the host is not US Cloud. The key needs the `error_tracking:write` scope.
- Name the `posthog.json` you wrote or changed, with its host and project ID.
- Say plainly that local runs are unchanged and send no release ID.
- Verification after the next production deploy: capture an exception, open it in Error Tracking. The stack trace shows the release with its version and commit, and the exception's `$release_id` equals the ID the deploy resolved.

#### Examples
- **Untraceable setup**: no CI config, no deploy script, and no start step you can open. Make no CI changes. Tell the user that their production deploy must run `hog error-tracking release -o text` (or the `PostHog/resolve-release@v2` action on GitHub Actions) and start the app with the printed ID in `POSTHOG_RELEASE_ID`. Link the {display_name} reference. If part of the path is recognisable (for example, a `Dockerfile` that an unknown CI builds), wire the parts you recognise and say exactly what the rest must pass in, such as `--build-arg POSTHOG_RELEASE_ID=…`.

## General tips
- Two different credentials: a **CI login** (the job's OIDC token, or a personal API key) resolves releases in CI; the **public project token** powers the SDK at runtime. Do not swap them, and never put a personal key in the app's environment.
- The SDK reads `POSTHOG_RELEASE_ID` once, when the client is created. Setting it after the app has started does nothing until the next restart.
- Only production deploys resolve releases. Pull requests, previews, tests, and local runs stay untouched.
- Only edit deploy files that already exist, and follow the patterns they already use.

## Framework guidelines

{commandments}
