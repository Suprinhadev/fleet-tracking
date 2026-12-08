-- Review only. Do not apply without explicit authorization and a backup.
create table if not exists public.role_permission_presets (
  id bigint generated always as identity primary key,
  organization_id uuid references public.organizations(id),
  role text not null check (role in ('manager', 'dispatcher', 'viewer')),
  permissions text[] not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id)
);

create unique index if not exists role_permission_presets_org_role_idx
  on public.role_permission_presets (organization_id, role)
  where organization_id is not null;
create unique index if not exists role_permission_presets_default_role_idx
  on public.role_permission_presets (role)
  where organization_id is null;
alter table public.role_permission_presets enable row level security;
revoke all on public.role_permission_presets from public, anon, authenticated;
grant all on public.role_permission_presets to service_role;
grant usage, select on sequence public.role_permission_presets_id_seq to service_role;

-- A single owner defines an administrative boundary; overlapping owners fail closed.
create or replace function public.role_preset_owner(p_organization uuid)
returns uuid language plpgsql stable security invoker
set search_path = public, pg_temp as $$
declare
  owner_organization uuid;
  owners integer;
begin
  if p_organization is null then return null; end if;
  if not exists (select 1 from public.get_organization_plan_chain(p_organization))
     or exists (select 1 from public.get_organization_plan_chain(p_organization)
                where cycle_detected or depth_limit_exceeded) then
    raise exception 'invalid organization hierarchy';
  end if;
  select count(*), min(p.organization_id::text)::uuid into owners, owner_organization
    from public.app_profiles p
    join public.get_organization_plan_chain(p_organization) c
      on c.organization_id = p.organization_id
    where p.role = 'owner';
  if owners > 1 then raise exception 'overlapping owners'; end if;
  if owner_organization is not null then
    if exists (select 1 from public.get_organization_tree(owner_organization)
               where depth_limit_exceeded)
       or (select count(*) from public.app_profiles p
           join public.get_organization_tree(owner_organization) t
             on t.organization_id = p.organization_id
           where p.role = 'owner') <> 1 then
      raise exception 'overlapping or invalid owner tree';
    end if;
  end if;
  return owner_organization;
end;
$$;

create or replace function public.get_role_permission_preset(p_organization uuid, p_role text)
returns jsonb language plpgsql stable security invoker
set search_path = public, pg_temp as $$
declare
  owner_organization uuid;
  preset public.role_permission_presets%rowtype;
begin
  if p_role not in ('manager', 'dispatcher', 'viewer') then
    raise exception 'invalid role';
  end if;
  owner_organization := public.role_preset_owner(p_organization);
  if owner_organization is not null then
    select * into preset from public.role_permission_presets
      where organization_id = owner_organization and role = p_role;
    if found then
      return jsonb_build_object('organizationId', owner_organization,
        'source', 'organization', 'permissions', preset.permissions);
    end if;
  end if;
  select * into preset from public.role_permission_presets
    where organization_id is null and role = p_role;
  if found then
    return jsonb_build_object('organizationId', owner_organization,
      'source', 'default', 'permissions', preset.permissions);
  end if;
  return jsonb_build_object('organizationId', owner_organization,
    'source', 'base', 'permissions', null);
end;
$$;

-- Audit, preset update, user count and session revocation share one transaction.
create or replace function public.update_role_permission_preset(
  p_actor uuid, p_organization uuid, p_role text,
  p_permissions text[], p_base_permissions text[]
) returns jsonb language plpgsql security invoker
set search_path = public, pg_temp as $$
declare
  previous_permissions text[];
  affected_ids uuid[];
  removed boolean;
  changed boolean;
  v_revoked_at timestamptz := clock_timestamp();
  actor public.app_profiles%rowtype;
  actor_permissions jsonb;
begin
  if p_role not in ('manager', 'dispatcher', 'viewer') or p_permissions is null then
    raise exception 'invalid role preset';
  end if;
  lock table public.role_permission_presets, public.app_profiles,
    public.user_permissions, public.app_sessions, public.organizations,
    public.organization_plans, public.plans
    in share row exclusive mode;
  v_revoked_at := clock_timestamp();
  select * into actor from public.app_profiles where user_id = p_actor;
  if not found or actor.role not in ('developer', 'owner') or actor.deleted_at is not null
     or (actor.disabled and (actor.blocked_until is null or actor.blocked_until > v_revoked_at))
     or (actor.role = 'owner' and actor.organization_id is distinct from p_organization) then
    raise exception 'actor no longer authorized';
  end if;
  select permissions || sensitive_permissions into actor_permissions
    from public.user_permissions where user_id = p_actor;
  if found and (not coalesce(actor_permissions ? 'users.manage', false) or
    (actor.role = 'owner' and exists (
      select 1 from unnest(p_permissions) permission
      where not coalesce(actor_permissions ? permission, false)
    ))) then
    raise exception 'actor permissions changed';
  end if;
  if p_organization is not null and
     public.role_preset_owner(p_organization) is distinct from p_organization then
    raise exception 'organization is not an owner boundary';
  end if;
  if p_organization is not null and exists (
    select 1 from public.get_organization_plan_chain(p_organization) c
    where c.organization_status <> 'active' or c.plan_id is null or c.plan_status <> 'active'
      or c.cycle_detected or c.depth_limit_exceeded
      or (actor.role = 'owner' and not coalesce(c.modules ? 'users', false))
      or exists (
        select 1 from unnest(p_permissions) permission
        where not coalesce(c.modules ? split_part(permission, '.', 1), false)
          or (permission like '%.export' and c.limits -> 'exports' = 'false'::jsonb)
          or (permission = 'playback.view'
            and jsonb_typeof(c.limits -> 'playbackDays') = 'number'
            and (c.limits ->> 'playbackDays')::numeric <= 0)
      )
  ) then
    raise exception 'organization plan changed';
  end if;
  select permissions into previous_permissions from public.role_permission_presets
    where organization_id is not distinct from p_organization and role = p_role;
  if previous_permissions is null and p_organization is not null then
    select permissions into previous_permissions from public.role_permission_presets
      where organization_id is null and role = p_role;
  end if;
  previous_permissions := coalesce(previous_permissions, p_base_permissions);
  changed := not (previous_permissions @> p_permissions and previous_permissions <@ p_permissions);
  removed := not (previous_permissions <@ p_permissions);

  select coalesce(array_agg(p.user_id), '{}'::uuid[]) into affected_ids
  from public.app_profiles p
  where changed and p.role = p_role
    and not exists (select 1 from public.user_permissions u where u.user_id = p.user_id)
    and (
      (p_organization is not null and public.role_preset_owner(p.organization_id) = p_organization)
      or (p_organization is null and not exists (
        select 1 from public.role_permission_presets r
        where r.role = p_role
          and r.organization_id = public.role_preset_owner(p.organization_id)
      ))
    );

  delete from public.role_permission_presets
    where organization_id is not distinct from p_organization and role = p_role;
  insert into public.role_permission_presets (organization_id, role, permissions, updated_by)
    values (p_organization, p_role, p_permissions, p_actor);
  if removed then
    update public.app_profiles set session_revoked_at =
      greatest(coalesce(session_revoked_at, v_revoked_at), v_revoked_at)
      where user_id = any(affected_ids);
    update public.app_sessions set revoked_at = v_revoked_at
      where user_id = any(affected_ids) and app_sessions.revoked_at is null;
  end if;
  insert into public.action_audit (action, entity_type, entity_id, user_id, organization_id, details)
    values ('role_preset_updated', 'role_preset', p_role, p_actor, p_organization,
      jsonb_build_object('role', p_role, 'previousPermissions', previous_permissions,
        'newPermissions', p_permissions, 'affectedUsersCount', cardinality(affected_ids)));
  return jsonb_build_object('affectedUsersCount', cardinality(affected_ids),
    'affectedUserIds', affected_ids, 'permissionsRemoved', removed);
end;
$$;

revoke all on function public.role_preset_owner(uuid) from public, anon, authenticated;
revoke all on function public.get_role_permission_preset(uuid, text) from public, anon, authenticated;
revoke all on function public.update_role_permission_preset(uuid, uuid, text, text[], text[]) from public, anon, authenticated;
grant execute on function public.role_preset_owner(uuid) to service_role;
grant execute on function public.get_role_permission_preset(uuid, text) to service_role;
grant execute on function public.update_role_permission_preset(uuid, uuid, text, text[], text[]) to service_role;
