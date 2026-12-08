-- Review only. Do not apply without explicit authorization and a backup.
create or replace function public.enforce_owner_boundary()
returns trigger language plpgsql security invoker
set search_path = public, pg_temp as $$
begin
  if new.role <> 'owner' then return new; end if;
  if tg_op = 'UPDATE' and old.role = 'owner'
     and old.organization_id is not distinct from new.organization_id then
    return new;
  end if;
  perform pg_advisory_xact_lock(22001, 1);
  if new.organization_id is null or not exists (
    select 1 from public.organizations o
    join public.organization_plans op on op.organization_id = o.id
    join public.plans p on p.id = op.plan_id
    where o.id = new.organization_id and o.parent_id is null
      and o.status = 'active' and p.status = 'active'
  ) or exists (
    select 1 from public.get_organization_tree(new.organization_id) t
    where t.depth_limit_exceeded
  ) or exists (
    select 1 from public.app_profiles p
    join public.get_organization_tree(new.organization_id) t
      on t.organization_id = p.organization_id
    where p.role = 'owner' and p.user_id <> new.user_id
  ) then raise exception 'invalid or occupied owner organization'; end if;
  return new;
end;
$$;
revoke all on function public.enforce_owner_boundary() from public, anon, authenticated;
drop trigger if exists enforce_owner_boundary on public.app_profiles;
create trigger enforce_owner_boundary
before insert or update of role, organization_id on public.app_profiles
for each row execute function public.enforce_owner_boundary();

create or replace function public.provision_owner_organization(
  p_actor uuid, p_user uuid, p_name text, p_plan uuid
) returns uuid language plpgsql security invoker
set search_path = public, pg_temp as $$
declare
  v_organization uuid;
begin
  lock table public.app_profiles, public.plans in share row exclusive mode;
  if not exists (
    select 1 from public.app_profiles
    where user_id = p_actor and role = 'developer' and deleted_at is null
      and not (disabled and (blocked_until is null or blocked_until > now()))
  ) then
    raise exception 'actor no longer authorized';
  end if;
  if not exists (select 1 from public.plans where id = p_plan and status = 'active') then
    raise exception 'active plan not found';
  end if;
  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'auth user not found';
  end if;
  insert into public.organizations (name, kind, parent_id, status)
    values (p_name, 'owner', null, 'active') returning id into v_organization;
  insert into public.organization_plans (organization_id, plan_id, assigned_by)
    values (v_organization, p_plan, p_actor);
  insert into public.app_profiles (user_id, role, display_name, disabled, organization_id)
    values (p_user, 'owner', p_name, false, v_organization);
  insert into public.action_audit (action, entity_type, entity_id, user_id, organization_id, details)
    values
      ('organization_created', 'organization', v_organization::text, p_actor, v_organization, '{}'::jsonb),
      ('organization_plan_assigned', 'organization', v_organization::text, p_actor, v_organization,
        jsonb_build_object('planId', p_plan)),
      ('user_created', 'user', p_user::text, p_actor, v_organization,
        jsonb_build_object('role', 'owner', 'assignedDeviceCount', 0));
  return v_organization;
end;
$$;
revoke all on function public.provision_owner_organization(uuid, uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.provision_owner_organization(uuid, uuid, text, uuid)
  to service_role;

create or replace function public.can_provision_existing_owner(
  p_organization uuid, p_devices bigint[]
) returns boolean language plpgsql stable security invoker
set search_path = public, pg_temp as $$
begin
  if p_devices is null or exists (select 1 from unnest(p_devices) d where d is null or d <= 0)
     or cardinality(p_devices) <> (select count(distinct d) from unnest(p_devices) d) then
    return false;
  end if;
  if not exists (
    select 1 from public.organizations o
    join public.organization_plans op on op.organization_id = o.id
    join public.plans p on p.id = op.plan_id
    where o.id = p_organization and o.parent_id is null
      and o.status = 'active' and p.status = 'active'
  ) then return false; end if;
  if exists (select 1 from public.get_organization_tree(p_organization) t
             where t.depth_limit_exceeded)
     or exists (
       select 1 from public.app_profiles p
       join public.get_organization_tree(p_organization) t
         on t.organization_id = p.organization_id
       where p.role = 'owner'
     ) then return false; end if;
  return cardinality(p_devices) = (
    select count(*) from public.fleet_vehicles v
    join public.get_organization_tree(p_organization) t
      on t.organization_id = v.organization_id
    where v.traccar_device_id = any(p_devices) and v.deleted_at is null
  );
end;
$$;

create or replace function public.provision_existing_owner(
  p_actor uuid, p_user uuid, p_name text, p_organization uuid, p_devices bigint[]
) returns uuid language plpgsql security invoker
set search_path = public, pg_temp as $$
begin
  lock table public.organizations, public.organization_plans, public.plans,
    public.app_profiles, public.user_permissions, public.fleet_vehicles,
    public.user_devices in share row exclusive mode;
  if not exists (
    select 1 from public.app_profiles p
    where p.user_id = p_actor and p.role = 'developer' and p.deleted_at is null
      and not (p.disabled and (p.blocked_until is null or p.blocked_until > now()))
  ) or exists (
    select 1 from public.user_permissions u where u.user_id = p_actor
      and not ((u.permissions || u.sensitive_permissions) ? 'users.manage')
  ) then raise exception 'actor no longer authorized'; end if;
  if not exists (select 1 from auth.users where id = p_user)
     or not public.can_provision_existing_owner(p_organization, p_devices) then
    raise exception 'invalid or occupied owner organization';
  end if;
  insert into public.app_profiles (user_id, role, display_name, disabled, organization_id)
    values (p_user, 'owner', p_name, false, p_organization);
  insert into public.user_devices (user_id, traccar_device_id)
    select p_user, device_id from unnest(p_devices) device_id;
  insert into public.action_audit (action, entity_type, entity_id, user_id, organization_id, details)
    values ('user_created', 'user', p_user::text, p_actor, p_organization,
      jsonb_build_object('role', 'owner', 'assignedDeviceCount', cardinality(p_devices),
                         'existingOrganization', true));
  return p_organization;
end;
$$;
revoke all on function public.can_provision_existing_owner(uuid, bigint[])
  from public, anon, authenticated;
revoke all on function public.provision_existing_owner(uuid, uuid, text, uuid, bigint[])
  from public, anon, authenticated;
grant execute on function public.can_provision_existing_owner(uuid, bigint[]) to service_role;
grant execute on function public.provision_existing_owner(uuid, uuid, text, uuid, bigint[])
  to service_role;
