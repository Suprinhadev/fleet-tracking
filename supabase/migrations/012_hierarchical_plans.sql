insert into public.organization_plans (
  organization_id,
  plan_id,
  assigned_by,
  assigned_at,
  updated_at
)
select
  organizations.id,
  plans.id,
  null,
  now(),
  now()
from public.organizations
cross join public.plans
where plans.code = 'completo'
on conflict (organization_id) do update
set plan_id = excluded.plan_id,
    assigned_by = null,
    assigned_at = now(),
    updated_at = now();

insert into public.action_audit (
  action,
  entity_type,
  entity_id,
  user_id,
  details
)
select
  'organization_plan_assigned',
  'organization',
  organization_plans.organization_id::text,
  null,
  jsonb_build_object('planCode', 'completo', 'source', 'migration_012')
from public.organization_plans
join public.organizations
  on organizations.id = organization_plans.organization_id
join public.plans
  on plans.id = organization_plans.plan_id
where plans.code = 'completo';

create or replace function public.get_organization_plan_chain(
  target_organization_id uuid
)
returns table (
  organization_id uuid,
  parent_id uuid,
  organization_status text,
  depth integer,
  plan_id uuid,
  plan_code text,
  plan_status text,
  modules jsonb,
  limits jsonb,
  cycle_detected boolean,
  depth_limit_exceeded boolean
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with recursive ancestry as (
    select
      organization.id,
      organization.parent_id,
      organization.status,
      0 as depth,
      array[organization.id] as visited
    from public.organizations as organization
    where organization.id = target_organization_id

    union all

    select
      parent.id,
      parent.parent_id,
      parent.status,
      ancestry.depth + 1,
      ancestry.visited || parent.id
    from ancestry
    join public.organizations as parent
      on parent.id = ancestry.parent_id
    where ancestry.depth < 63
      and not parent.id = any(ancestry.visited)
  )
  select
    ancestry.id,
    ancestry.parent_id,
    ancestry.status,
    ancestry.depth,
    organization_plan.plan_id,
    plan.code,
    plan.status,
    plan.modules,
    plan.limits,
    ancestry.parent_id = any(ancestry.visited),
    ancestry.depth = 63
      and ancestry.parent_id is not null
      and not ancestry.parent_id = any(ancestry.visited)
  from ancestry
  left join public.organization_plans as organization_plan
    on organization_plan.organization_id = ancestry.id
  left join public.plans as plan
    on plan.id = organization_plan.plan_id
  order by ancestry.depth;
$$;

create or replace function public.get_organization_tree(
  root_organization_id uuid
)
returns table (
  organization_id uuid,
  parent_id uuid,
  depth integer,
  depth_limit_exceeded boolean
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with recursive descendants as (
    select
      organization.id,
      organization.parent_id,
      0 as depth,
      array[organization.id] as visited
    from public.organizations as organization
    where organization.id = root_organization_id

    union all

    select
      child.id,
      child.parent_id,
      descendants.depth + 1,
      descendants.visited || child.id
    from descendants
    join public.organizations as child
      on child.parent_id = descendants.id
    where descendants.depth < 63
      and not child.id = any(descendants.visited)
  )
  select
    descendants.id,
    descendants.parent_id,
    descendants.depth,
    descendants.depth = 63 and exists (
      select 1
      from public.organizations as child
      where child.parent_id = descendants.id
        and not child.id = any(descendants.visited)
    )
  from descendants
  order by descendants.depth;
$$;

create or replace function public.assign_organization_plan(
  target_organization_id uuid,
  target_plan_id uuid,
  changed_by_user_id uuid
)
returns setof public.organization_plans
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  assigned_plan public.organization_plans%rowtype;
  was_assigned boolean;
  target_plan_code text;
begin
  if not exists (
    select 1 from public.organizations where id = target_organization_id
  ) then
    raise exception 'Organization not found';
  end if;

  select code into target_plan_code
  from public.plans
  where id = target_plan_id and status = 'active';
  if target_plan_code is null then
    raise exception 'Active plan not found';
  end if;

  select exists (
    select 1 from public.organization_plans
    where organization_id = target_organization_id
  ) into was_assigned;

  insert into public.organization_plans (
    organization_id,
    plan_id,
    assigned_by,
    updated_at
  )
  values (
    target_organization_id,
    target_plan_id,
    changed_by_user_id,
    now()
  )
  on conflict (organization_id) do update
    set plan_id = excluded.plan_id,
        assigned_by = excluded.assigned_by,
        updated_at = now()
  returning * into assigned_plan;

  insert into public.action_audit (
    action,
    entity_type,
    entity_id,
    user_id,
    details
  )
  values (
    case when was_assigned
      then 'organization_plan_updated'
      else 'organization_plan_assigned'
    end,
    'organization',
    target_organization_id::text,
    changed_by_user_id,
    jsonb_build_object('planId', target_plan_id, 'planCode', target_plan_code)
  );

  return next assigned_plan;
end;
$$;

create or replace function public.create_organization_with_plan(
  organization_name text,
  organization_kind text,
  parent_organization_id uuid,
  contact_name text,
  contact_email text,
  contact_phone text,
  organization_nuit text,
  organization_logo_url text,
  organization_status text,
  target_plan_id uuid,
  created_by_user_id uuid,
  plan_inherited boolean
)
returns setof public.organizations
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  created_organization public.organizations%rowtype;
  target_plan_code text;
begin
  select code into target_plan_code
  from public.plans
  where id = target_plan_id and status = 'active';
  if target_plan_code is null then
    raise exception 'Active plan not found';
  end if;

  insert into public.organizations (
    parent_id,
    name,
    kind,
    status,
    contact_name,
    email,
    phone,
    nuit,
    logo_url
  )
  values (
    parent_organization_id,
    organization_name,
    organization_kind,
    organization_status,
    contact_name,
    contact_email,
    contact_phone,
    organization_nuit,
    organization_logo_url
  )
  returning * into created_organization;

  insert into public.organization_plans (
    organization_id,
    plan_id,
    assigned_by
  )
  values (
    created_organization.id,
    target_plan_id,
    created_by_user_id
  );

  insert into public.action_audit (
    action,
    entity_type,
    entity_id,
    user_id,
    details
  )
  values
    (
      'organization_created',
      'organization',
      created_organization.id::text,
      created_by_user_id,
      jsonb_build_object(
        'name', created_organization.name,
        'kind', created_organization.kind,
        'parentId', parent_organization_id,
        'planCode', target_plan_code,
        'planInherited', plan_inherited
      )
    ),
    (
      'organization_plan_assigned',
      'organization',
      created_organization.id::text,
      created_by_user_id,
      jsonb_build_object(
        'planId', target_plan_id,
        'planCode', target_plan_code,
        'inherited', plan_inherited
      )
    );

  return next created_organization;
end;
$$;

revoke all on function public.get_organization_plan_chain(uuid) from public, anon, authenticated;
revoke all on function public.get_organization_tree(uuid) from public, anon, authenticated;
revoke all on function public.assign_organization_plan(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.create_organization_with_plan(text, text, uuid, text, text, text, text, text, text, uuid, uuid, boolean) from public, anon, authenticated;

grant execute on function public.get_organization_plan_chain(uuid) to service_role;
grant execute on function public.get_organization_tree(uuid) to service_role;
grant execute on function public.assign_organization_plan(uuid, uuid, uuid) to service_role;
grant execute on function public.create_organization_with_plan(text, text, uuid, text, text, text, text, text, text, uuid, uuid, boolean) to service_role;
