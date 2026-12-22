-- One row per job someone asked for. pg-boss owns the job's state and tries.
-- A job that's put back becomes a new pg-boss job, so other tables point at this id.
create table job_runs (
    id integer generated always as identity primary key,
    queue text not null,
    payload jsonb not null,
    requested_by text not null,
    boss_id uuid not null unique,
    agent text,
    agent_try integer,
    note text,
    created_at timestamptz not null default now()
);

comment on column job_runs.boss_id is 'The current pg-boss job.';
comment on column job_runs.agent is 'The person whose agent took it last.';
comment on column job_runs.agent_try is 'The pg-boss retry count when that agent took it. On any other try, the app has the job.';
comment on column job_runs.note is 'Why it was last put back.';
