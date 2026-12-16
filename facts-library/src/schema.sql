-- Accuracy-first schema for Facts Library (HostHog Managed Postgres).

create table if not exists repositories (
    slug text primary key check (slug ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'),
    default_branch text not null default 'main',
    bound_ref text not null default 'HEAD',
    bound_sha text check (bound_sha is null or bound_sha ~ '^[0-9a-f]{40}$'),
    last_processed_sha text check (last_processed_sha is null or last_processed_sha ~ '^[0-9a-f]{40}$'),
    updated_at timestamptz not null default now()
);
alter table repositories add column if not exists bound_ref text not null default 'HEAD';
alter table repositories add column if not exists bound_sha text;

create table if not exists worker_pool (
    id smallint primary key default 1 check (id = 1),
    paused boolean not null default false,
    updated_at timestamptz not null default now()
);
insert into worker_pool (id, paused) values (1, false) on conflict do nothing;

create table if not exists decisions (
    id text primary key check (id ~ '^D-[0-9]{3,}$'),
    title text not null,
    kind text not null check (kind in ('entrypoint', 'grouping', 'rule')),
    status text not null default 'proposed' check (status in ('proposed', 'active', 'rejected', 'superseded')),
    priority int not null default 50,
    scope_summary text not null,
    triggers jsonb not null default '{}'::jsonb,
    apply jsonb not null default '{}'::jsonb,
    body_md text not null default '',
    updated_by text not null,
    updated_at timestamptz not null default now()
);

create table if not exists decision_revisions (
    id bigint generated always as identity primary key,
    decision_id text not null references decisions(id),
    title text not null,
    status text not null check (status in ('proposed', 'active', 'rejected', 'superseded')),
    priority int not null,
    scope_summary text not null,
    triggers jsonb not null,
    apply jsonb not null,
    body_md text not null,
    changed_by text not null,
    changed_at timestamptz not null default now()
);
create index if not exists decision_revisions_decision_id_idx on decision_revisions (decision_id);

create table if not exists labels (
    id bigint generated always as identity primary key,
    slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]*$'),
    tier text not null check (tier in ('platform', 'product', 'misc', 'category')),
    description text not null default '',
    tracked boolean not null default false,
    updated_by text not null default 'system',
    updated_at timestamptz not null default now()
);

create table if not exists facts (
    id bigint generated always as identity primary key,
    code text not null unique check (code ~ '^(SRF|FCT|PRQ|PRC)-[A-Z][A-Z0-9]*-[0-9]{4,}$'),
    canonical_key text not null unique,
    fact_type text not null check (fact_type in ('surface', 'prerequisite', 'procedure', 'behavior')),
    parent_surface_id bigint references facts(id),
    kind text not null check (kind in ('api', 'ui', 'settings', 'mcp', 'hogql', 'ingest', 'toolbar', 'cdp', 'cli', 'rbac', 'doc')),
    internal_name text not null,
    public_name text not null,
    summary text not null default '',
    exposure text not null check (exposure in ('public', 'flag_gated', 'staff_only', 'internal')),
    release_stage text not null default 'ga' check (release_stage in ('alpha', 'beta', 'ga', 'deprecated')),
    is_cloud_only boolean not null default false,
    is_plan_gated boolean not null default false,
    feature_flags text[] not null default '{}',
    status text not null default 'active' check (status in ('proposed', 'active', 'contested', 'removed')),
    docs_status text not null default 'unknown' check (docs_status in ('unknown', 'covered', 'miss')),
    docs_path text,
    docs_line int check (docs_line is null or docs_line >= 1),
    docs_excerpt text not null default '',
    docs_checked_sha text check (docs_checked_sha is null or docs_checked_sha ~ '^[0-9a-f]{40}$'),
    first_seen_sha text not null check (first_seen_sha ~ '^[0-9a-f]{40}$'),
    last_seen_sha text not null check (last_seen_sha ~ '^[0-9a-f]{40}$'),
    removed_at timestamptz,
    updated_by text not null default 'system',
    search_tsv tsvector generated always as (
        to_tsvector('simple', code || ' ' || internal_name || ' ' || public_name || ' ' || canonical_key || ' ' || summary)
    ) stored,
    updated_at timestamptz not null default now(),
    constraint facts_hierarchy_chk check (
        (fact_type = 'surface' and parent_surface_id is null)
        or (fact_type <> 'surface' and parent_surface_id is not null)
    ),
    constraint facts_flag_gated_chk check (
        exposure <> 'flag_gated' or cardinality(feature_flags) > 0
    ),
    constraint facts_removed_at_chk check (
        (status = 'removed') = (removed_at is not null)
    )
);

create index if not exists facts_active_surfaces_idx
    on facts (kind, exposure, code)
    include (internal_name, public_name, release_stage)
    where status = 'active' and fact_type = 'surface';

create index if not exists facts_parent_surface_idx
    on facts (parent_surface_id, fact_type, code)
    where status = 'active' and parent_surface_id is not null;

create index if not exists facts_feature_flags_gin
    on facts using gin (feature_flags)
    where cardinality(feature_flags) > 0;

create index if not exists facts_search_tsv_gin on facts using gin (search_tsv);

create table if not exists fact_pins (
    id bigint generated always as identity primary key,
    fact_id bigint not null references facts(id) on delete cascade,
    repo text not null references repositories(slug),
    path text not null,
    symbol text not null default '',
    quote text not null check (length(btrim(quote)) > 0),
    start_line int not null check (start_line >= 1),
    end_line int not null check (end_line >= start_line),
    commit_sha text not null check (commit_sha ~ '^[0-9a-f]{40}$'),
    unique (fact_id, repo, path, start_line, end_line)
);
create index if not exists fact_pins_path_idx on fact_pins (path text_pattern_ops, fact_id);

create table if not exists job_runs (
    id bigint generated always as identity primary key,
    queue text not null check (queue in (
        'propose_entrypoints',
        'discover_surfaces',
        'crawl_behavior',
        'compile_reference',
        'replay_diffs',
        'draft_docs_fix',
        'daily_dump'
    )),
    status text not null default 'queued' check (status in ('queued', 'running', 'completed', 'failed', 'cancelled')),
    step text not null default 'queued',
    priority int not null default 50,
    domain_slug text,
    scope_label text not null default '',
    payload jsonb not null default '{}'::jsonb,
    result jsonb,
    error text,
    requested_by text not null,
    boss_job_id text unique,
    created_at timestamptz not null default now(),
    started_at timestamptz,
    finished_at timestamptz
);

-- Additive upgrades for existing Slice 1/2 databases.
alter table facts add column if not exists docs_status text not null default 'unknown';
alter table facts add column if not exists docs_path text;
alter table facts add column if not exists docs_line int;
alter table facts add column if not exists docs_excerpt text not null default '';
alter table facts add column if not exists docs_checked_sha text;
alter table facts drop constraint if exists facts_docs_status_check;
alter table facts add constraint facts_docs_status_check check (docs_status in ('unknown', 'covered', 'miss'));
alter table job_runs add column if not exists step text not null default 'queued';
alter table job_runs add column if not exists priority int not null default 50;
alter table job_runs add column if not exists domain_slug text;
alter table job_runs add column if not exists scope_label text not null default '';
alter table job_runs drop constraint if exists job_runs_queue_check;
alter table job_runs add constraint job_runs_queue_check check (queue in (
    'propose_entrypoints',
    'discover_surfaces',
    'crawl_behavior',
    'compile_reference',
    'replay_diffs',
    'draft_docs_fix',
    'daily_dump'
));
alter table job_runs drop constraint if exists job_runs_status_check;
alter table job_runs add constraint job_runs_status_check check (status in ('queued', 'running', 'completed', 'failed', 'cancelled'));

create index if not exists job_runs_inflight_idx on job_runs (status) where status in ('queued', 'running');
create index if not exists job_runs_queue_fifo_idx on job_runs (priority desc, id asc) where status = 'queued';

create table if not exists fact_labels (
    fact_id bigint not null references facts(id) on delete cascade,
    label_id bigint not null references labels(id) on delete cascade,
    assigned_by text not null check (assigned_by in ('deterministic', 'agent', 'human')),
    decision_id text references decisions(id),
    job_run_id bigint references job_runs(id),
    assigned_at timestamptz not null default now(),
    primary key (fact_id, label_id)
);
create index if not exists fact_labels_label_fact_idx on fact_labels (label_id, fact_id);
create index if not exists fact_labels_decision_id_idx on fact_labels (decision_id);
create index if not exists fact_labels_job_run_id_idx on fact_labels (job_run_id);

create table if not exists doc_sections (
    id bigint generated always as identity primary key,
    label_id bigint not null references labels(id) on delete cascade,
    section_key text not null,
    section_kind text not null check (section_kind in ('overview', 'prerequisites', 'procedures', 'facts')),
    position int not null check (position >= 0),
    heading text not null,
    body_md text not null,
    fact_codes text[] not null default '{}',
    source_sha text not null check (source_sha ~ '^[0-9a-f]{40}$'),
    updated_at timestamptz not null default now(),
    unique (label_id, section_key)
);
create index if not exists doc_sections_label_pos_idx on doc_sections (label_id, position);
create index if not exists doc_sections_fact_codes_gin on doc_sections using gin (fact_codes);

create table if not exists doc_changes (
    id bigint generated always as identity primary key,
    job_run_id bigint references job_runs(id),
    domain_slug text not null,
    target_repo text not null default 'PostHog/posthog.com' check (target_repo ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'),
    target_path text not null,
    target_sha text check (target_sha is null or target_sha ~ '^[0-9a-f]{40}$'),
    fact_codes text[] not null check (cardinality(fact_codes) between 1 and 4),
    patch_diff text not null,
    pr_brief_md text not null default '',
    pr_url text,
    status text not null default 'ready' check (status in ('ready', 'opened', 'archived')),
    created_by text not null,
    created_at timestamptz not null default now()
);
create index if not exists doc_changes_domain_idx on doc_changes (domain_slug, created_at desc);
alter table doc_changes add column if not exists target_sha text;

create table if not exists fact_changes (
    id bigint generated always as identity primary key,
    job_run_id bigint references job_runs(id),
    fact_id bigint not null references facts(id),
    change_kind text not null check (change_kind in ('added', 'updated', 'removed')),
    before_state jsonb,
    after_state jsonb,
    changed_by text not null check (length(btrim(changed_by)) > 0),
    created_at timestamptz not null default now()
);
create index if not exists fact_changes_job_run_idx on fact_changes (job_run_id, change_kind) where job_run_id is not null;
create index if not exists fact_changes_fact_id_idx on fact_changes (fact_id);
