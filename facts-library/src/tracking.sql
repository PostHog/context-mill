-- Facts and their label links are written together. A deferred check sees the
-- finished transaction and also protects direct SQL and old jobs in the queue.
create or replace function assert_catalog_owner(fid bigint) returns void language plpgsql as $$
declare
    owner record;
    seen boolean := false;
begin
    if not exists (select 1 from facts where id=fid) then return; end if;
    for owner in
        select l.slug,l.tracked from labels l join fact_labels fl on fl.label_id=l.id
        where fl.fact_id=fid order by l.slug for share of l
    loop
        seen := true;
        if not owner.tracked then
            raise exception 'Track % before writing to its catalog.', owner.slug;
        end if;
    end loop;
    if not seen then raise exception 'Track a domain and assign the fact before saving.'; end if;
end $$;

create or replace function check_catalog_owner() returns trigger language plpgsql as $$
declare
    fid bigint;
    parent bigint;
begin
    if tg_table_name='facts' then
        fid := new.id;
    elsif tg_op='DELETE' then
        fid := old.fact_id;
    else
        fid := new.fact_id;
        if tg_op='UPDATE' and old.fact_id is distinct from new.fact_id then
            perform assert_catalog_owner(old.fact_id);
        end if;
    end if;
    perform assert_catalog_owner(fid);
    select parent_surface_id into parent from facts where id=fid;
    if parent is not null then perform assert_catalog_owner(parent); end if;
    return null;
end $$;

do $$
declare
    relation text;
begin
    foreach relation in array array['facts','fact_labels','fact_pins','fact_changes','doc_checks','doc_bindings','verification_jobs']
    loop
        if not exists(select from pg_trigger where tgrelid=relation::regclass and tgname='tracked_owner') then
            execute format('create constraint trigger tracked_owner after insert or update %s on %I
                            deferrable initially deferred for each row execute function check_catalog_owner()',
                           case when relation='facts' then '' else 'or delete' end,relation);
        end if;
    end loop;
end $$;

create or replace function check_document_owner() returns trigger language plpgsql as $$
declare
    domain_id bigint;
    fact_code text;
    fid bigint;
    data record;
begin
    if tg_op='DELETE' then data:=old; else data:=new; end if;
    if tg_table_name='doc_changes' then
        select id into domain_id from labels where slug=data.domain_slug and tracked for share;
        if tg_op<>'DELETE' and data.status='ready' and (
            data.created_by is distinct from 'worker@hogref.local' or not exists(
             select 1 from job_runs j where j.id=data.job_run_id and j.queue='draft_docs_fix' and j.status='running'
             and j.domain_slug=data.domain_slug and j.payload->>'target_path'=data.target_path
             and j.payload->>'target_sha'=data.target_sha and j.payload->'fact_codes'=to_jsonb(data.fact_codes)
             and not j.payload ?| array['patch_diff','pr_brief_md','before','after']
          )
        ) then raise exception 'A ready patch requires a matching draft worker.'; end if;
    else
        select id into domain_id from labels where id=data.label_id and tracked for share;
    end if;
    if domain_id is null then raise exception 'Track the domain before editing docs.'; end if;
    if tg_op='DELETE' then return old; end if;
    foreach fact_code in array data.fact_codes loop
        select f.id into fid from facts f join fact_labels fl on fl.fact_id=f.id
            where fl.label_id=domain_id and f.code=fact_code;
        if fid is null then raise exception 'Track the cited fact in this domain first.'; end if;
        perform assert_catalog_owner(fid);
    end loop;
    return new;
end $$;
create or replace trigger tracked_document before insert or update or delete on doc_changes
    for each row execute function check_document_owner();
create or replace trigger tracked_document before insert or update or delete on doc_sections
    for each row execute function check_document_owner();


alter table labels add column if not exists worker_managed boolean not null default false;

-- A suggestion can be superseded or accepted. Its original pass is immutable.
create table if not exists discovery_passes (
    job_run_id bigint primary key references job_runs(id),
    domain_slug text not null references labels(slug),
    source_sha text not null,
    model text not null,
    manifest_sha256 text not null,
    answers jsonb not null check (jsonb_typeof(answers)='array'),
    frozen_at timestamptz not null default now()
);
create or replace function freeze_discovery_pass() returns trigger language plpgsql as $$
begin
    raise exception 'Discovery passes are immutable. Run discovery again.';
end $$;
create or replace trigger discovery_history before update or delete on discovery_passes
    for each row execute function freeze_discovery_pass();

alter table candidates add column if not exists suggestion_job_id bigint references discovery_passes(job_run_id);
alter table candidates add column if not exists approved_job_id bigint references discovery_passes(job_run_id);
alter table doc_checks add column if not exists job_run_id bigint references job_runs(id);


update labels l set worker_managed=true where not worker_managed and exists(
    select 1 from job_runs j where j.domain_slug=l.slug and j.queue='discover_surfaces'
        and j.payload->'classify'='true'::jsonb
);

create table if not exists discovery_leads (
    job_run_id bigint not null references discovery_passes(job_run_id),
    identity text not null,
    docs_sha text not null,
    path text not null,
    line integer not null,
    related text[] not null,
    reason text not null,
    primary key(job_run_id,identity,path,line)
);


create table if not exists claim_dependencies (
    fact_id bigint not null references facts(id) on delete cascade,
    surface_id bigint not null references facts(id),
    primary key (fact_id,surface_id),
    check (fact_id<>surface_id)
);
create index if not exists claim_dependencies_surface on claim_dependencies(surface_id);

-- A multi-registration claim cannot outlive the review of any member.
create or replace function invalidate_claim_dependencies() returns trigger language plpgsql as $$
declare
    affected text[];
begin
    with stale as (
      update facts set needs_recheck=true
      where id in (select fact_id from claim_dependencies where surface_id=old.id)
      returning code
    ) select array_agg(code) into affected from stale;
    if affected is not null then
        update doc_changes set status='archived' where status='ready' and fact_codes && affected;
        delete from doc_sections where fact_codes && affected;
    end if;
    return null;
end $$;
create or replace trigger related_approval_changed after update on facts
    for each row when (old.fact_type='surface' and
        (old.exposure, old.public_name, old.status, old.needs_recheck, old.feature_flags, old.is_cloud_only,
         old.is_plan_gated, old.release_stage, old.requires_reproduction)
        is distinct from
        (new.exposure, new.public_name, new.status, new.needs_recheck, new.feature_flags, new.is_cloud_only,
         new.is_plan_gated, new.release_stage, new.requires_reproduction))
    execute function invalidate_claim_dependencies();
