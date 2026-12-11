-- The user reported applying this SQL to Supabase on 2026-12-11, but is unsure
-- whether it had already been applied. Verify remote functions and privileges
-- with read-only queries before any further execution.
-- Serializes quota-consuming writes on the organization-tree root row.

create or replace function public.assert_organization_quota(
  target_organization_id uuid,
  quota_name text,
  requested_count integer,
  excluded_user_id uuid default null,
  excluded_device_id bigint default null
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  root_organization_id uuid;
  ancestor record;
  subtree_ids uuid[];
  subtree_depth_exceeded boolean;
  limit_value numeric;
  current_count bigint;
begin
  if quota_name is null
     or quota_name not in ('organizations', 'users', 'vehicles')
     or requested_count is null
     or requested_count <= 0 then
    raise exception using
      errcode = 'P0001',
      message = 'organization_quota:Pedido de quota inválido';
  end if;

  select chain.organization_id
    into root_organization_id
  from public.get_organization_plan_chain(target_organization_id) as chain
  order by chain.depth desc
  limit 1;

  if root_organization_id is null then
    raise exception using
      errcode = 'P0001',
      message = 'organization_quota:Hierarquia organizacional inválida';
  end if;

  perform 1
  from public.organizations
  where id = root_organization_id
  for update;

  if not found then
    raise exception using
      errcode = 'P0001',
      message = 'organization_quota:Organização não encontrada';
  end if;

  for ancestor in
    select chain.*
    from public.get_organization_plan_chain(target_organization_id) as chain
    order by chain.depth
  loop
    if ancestor.cycle_detected or ancestor.depth_limit_exceeded then
      raise exception using
        errcode = 'P0001',
        message = 'organization_quota:Hierarquia organizacional inválida';
    end if;
    if ancestor.organization_status <> 'active' then
      raise exception using
        errcode = 'P0001',
        message = 'organization_quota:Organização suspensa. Contacte o suporte.';
    end if;
    if ancestor.plan_id is null or ancestor.plan_status <> 'active' then
      raise exception using
        errcode = 'P0001',
        message = 'organization_quota:Organização sem plano activo. Contacte o suporte.';
    end if;

    select
      array_agg(tree.organization_id),
      coalesce(bool_or(tree.depth_limit_exceeded), false)
      into subtree_ids, subtree_depth_exceeded
    from public.get_organization_tree(ancestor.organization_id) as tree;

    if subtree_ids is null or subtree_depth_exceeded then
      raise exception using
        errcode = 'P0001',
        message = 'organization_quota:Hierarquia organizacional inválida';
    end if;

    if jsonb_typeof(ancestor.limits -> quota_name) is distinct from 'number' then
      raise exception using
        errcode = 'P0001',
        message = 'organization_quota:Quota não configurada no plano';
    end if;

    begin
      limit_value := (ancestor.limits ->> quota_name)::numeric;
    exception
      when invalid_text_representation or numeric_value_out_of_range then
        raise exception using
          errcode = 'P0001',
          message = 'organization_quota:Quota inválida';
    end;

    if limit_value < 0 or trunc(limit_value) <> limit_value then
      raise exception using
        errcode = 'P0001',
        message = 'organization_quota:Quota inválida';
    end if;

    if quota_name = 'organizations' then
      select greatest(count(*) - 1, 0)
        into current_count
      from unnest(subtree_ids) as subtree(organization_id);
    elsif quota_name = 'users' then
      select count(*)
        into current_count
      from public.app_profiles as profile
      where profile.organization_id = any(subtree_ids)
        and (excluded_user_id is null or profile.user_id <> excluded_user_id);
    else
      select count(distinct vehicle.traccar_device_id)
        into current_count
      from public.fleet_vehicles as vehicle
      where (
        vehicle.organization_id = any(subtree_ids)
        or vehicle.customer_organization_id = any(subtree_ids)
      )
        and (
          excluded_device_id is null
          or vehicle.traccar_device_id <> excluded_device_id
        );
    end if;

    if current_count + requested_count > limit_value then
      raise exception using
        errcode = 'P0001',
        message = format(
          'organization_quota:Limite de %s atingido pelo plano %s',
          quota_name,
          coalesce(ancestor.plan_code, 'organization')
        );
    end if;
  end loop;
end;
$$;

create or replace function public.create_organization_with_plan_and_quota(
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
  plan_inherited boolean,
  enforce_owner_quota boolean
)
returns setof public.organizations
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  created_organization public.organizations%rowtype;
  target_plan_code text;
begin
  if enforce_owner_quota then
    if parent_organization_id is null then
      raise exception using
        errcode = 'P0001',
        message = 'organization_quota:A organização-mãe é obrigatória';
    end if;
    perform public.assert_organization_quota(
      parent_organization_id,
      'organizations',
      1
    );
  end if;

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

create or replace function public.create_app_user_with_quota(
  target_user_id uuid,
  target_organization_id uuid,
  target_role text,
  target_display_name text,
  target_device_ids bigint[],
  target_preset text,
  target_permissions jsonb,
  target_sensitive_permissions jsonb,
  target_playback_max_days integer,
  changed_by_user_id uuid,
  enforce_owner_quota boolean
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if enforce_owner_quota then
    perform public.assert_organization_quota(
      target_organization_id,
      'users',
      1,
      target_user_id
    );
  end if;

  insert into public.app_profiles (
    user_id,
    role,
    display_name,
    disabled,
    organization_id
  )
  values (
    target_user_id,
    target_role,
    target_display_name,
    false,
    target_organization_id
  );

  insert into public.user_devices (user_id, traccar_device_id)
  select target_user_id, device_id
  from (
    select distinct unnest(coalesce(target_device_ids, '{}'::bigint[])) as device_id
  ) as assignments;

  insert into public.user_permissions (
    user_id,
    preset,
    permissions,
    sensitive_permissions,
    playback_max_days,
    updated_by
  )
  values (
    target_user_id,
    target_preset,
    coalesce(target_permissions, '[]'::jsonb),
    coalesce(target_sensitive_permissions, '[]'::jsonb),
    target_playback_max_days,
    changed_by_user_id
  );
end;
$$;

create or replace function public.create_fleet_vehicle_with_quota(
  vehicle_data jsonb,
  enforce_owner_quota boolean
)
returns setof public.fleet_vehicles
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  created_vehicle public.fleet_vehicles%rowtype;
  target_organization_id uuid;
begin
  target_organization_id := nullif(vehicle_data ->> 'organization_id', '')::uuid;
  if enforce_owner_quota then
    perform public.assert_organization_quota(
      target_organization_id,
      'vehicles',
      1,
      null,
      (vehicle_data ->> 'traccar_device_id')::bigint
    );
  end if;

  insert into public.fleet_vehicles (
    traccar_device_id,
    name,
    plate,
    brand,
    model,
    year,
    vehicle_type,
    imei,
    owner_name,
    color,
    photo_url,
    organization_id,
    customer_organization_id,
    chassis,
    sim_phone,
    registration_status,
    speed_limit_kmh
  )
  values (
    (vehicle_data ->> 'traccar_device_id')::bigint,
    vehicle_data ->> 'name',
    nullif(vehicle_data ->> 'plate', ''),
    nullif(vehicle_data ->> 'brand', ''),
    nullif(vehicle_data ->> 'model', ''),
    nullif(vehicle_data ->> 'year', '')::integer,
    nullif(vehicle_data ->> 'vehicle_type', ''),
    nullif(vehicle_data ->> 'imei', ''),
    nullif(vehicle_data ->> 'owner_name', ''),
    nullif(vehicle_data ->> 'color', ''),
    nullif(vehicle_data ->> 'photo_url', ''),
    target_organization_id,
    nullif(vehicle_data ->> 'customer_organization_id', '')::uuid,
    nullif(vehicle_data ->> 'chassis', ''),
    nullif(vehicle_data ->> 'sim_phone', ''),
    coalesce(nullif(vehicle_data ->> 'registration_status', ''), 'active'),
    nullif(vehicle_data ->> 'speed_limit_kmh', '')::integer
  )
  returning * into created_vehicle;

  return next created_vehicle;
end;
$$;

create or replace function public.upsert_fleet_vehicle_with_quota(
  vehicle_data jsonb,
  enforce_owner_quota boolean
)
returns setof public.fleet_vehicles
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  current_vehicle public.fleet_vehicles%rowtype;
  updated_vehicle public.fleet_vehicles%rowtype;
  target_device_id bigint;
  target_organization_id uuid;
begin
  target_device_id := (vehicle_data ->> 'traccar_device_id')::bigint;
  target_organization_id := nullif(vehicle_data ->> 'organization_id', '')::uuid;

  if enforce_owner_quota then
    perform public.assert_organization_quota(
      target_organization_id,
      'vehicles',
      1,
      null,
      target_device_id
    );
  end if;

  select * into current_vehicle
  from public.fleet_vehicles
  where traccar_device_id = target_device_id
  for update;

  if found then
    if current_vehicle.deleted_at is not null then
      raise exception using
        errcode = 'P0001',
        message = 'vehicle_not_found:Vehicle not found';
    end if;

    updated_vehicle := jsonb_populate_record(current_vehicle, vehicle_data);
    update public.fleet_vehicles
    set name = updated_vehicle.name,
        plate = updated_vehicle.plate,
        brand = updated_vehicle.brand,
        model = updated_vehicle.model,
        year = updated_vehicle.year,
        vehicle_type = updated_vehicle.vehicle_type,
        imei = updated_vehicle.imei,
        owner_name = updated_vehicle.owner_name,
        color = updated_vehicle.color,
        photo_url = updated_vehicle.photo_url,
        updated_at = updated_vehicle.updated_at,
        organization_id = updated_vehicle.organization_id,
        customer_organization_id = updated_vehicle.customer_organization_id,
        chassis = updated_vehicle.chassis,
        sim_phone = updated_vehicle.sim_phone,
        registration_status = updated_vehicle.registration_status,
        speed_limit_kmh = updated_vehicle.speed_limit_kmh
    where traccar_device_id = target_device_id
    returning * into updated_vehicle;
  else
    insert into public.fleet_vehicles (
      traccar_device_id,
      name,
      plate,
      brand,
      model,
      year,
      vehicle_type,
      imei,
      owner_name,
      color,
      photo_url,
      updated_at,
      organization_id,
      customer_organization_id,
      chassis,
      sim_phone,
      registration_status,
      speed_limit_kmh
    )
    values (
      target_device_id,
      vehicle_data ->> 'name',
      nullif(vehicle_data ->> 'plate', ''),
      nullif(vehicle_data ->> 'brand', ''),
      nullif(vehicle_data ->> 'model', ''),
      nullif(vehicle_data ->> 'year', '')::integer,
      nullif(vehicle_data ->> 'vehicle_type', ''),
      nullif(vehicle_data ->> 'imei', ''),
      nullif(vehicle_data ->> 'owner_name', ''),
      nullif(vehicle_data ->> 'color', ''),
      nullif(vehicle_data ->> 'photo_url', ''),
      coalesce(nullif(vehicle_data ->> 'updated_at', '')::timestamptz, now()),
      target_organization_id,
      nullif(vehicle_data ->> 'customer_organization_id', '')::uuid,
      nullif(vehicle_data ->> 'chassis', ''),
      nullif(vehicle_data ->> 'sim_phone', ''),
      coalesce(nullif(vehicle_data ->> 'registration_status', ''), 'active'),
      nullif(vehicle_data ->> 'speed_limit_kmh', '')::integer
    )
    returning * into updated_vehicle;
  end if;

  return next updated_vehicle;
end;
$$;

create or replace function public.set_fleet_vehicle_organization_with_quota(
  target_device_id bigint,
  target_organization_id uuid,
  target_customer_organization_id uuid,
  changed_by_user_id uuid,
  responsible_user_id uuid,
  assignment_reason text,
  enforce_owner_quota boolean
)
returns setof public.fleet_vehicles
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  current_vehicle public.fleet_vehicles%rowtype;
  updated_vehicle public.fleet_vehicles%rowtype;
begin
  if enforce_owner_quota then
    perform public.assert_organization_quota(
      target_organization_id,
      'vehicles',
      1,
      null,
      target_device_id
    );
  end if;

  select * into current_vehicle
  from public.fleet_vehicles
  where traccar_device_id = target_device_id
  for update;

  if not found or current_vehicle.deleted_at is not null then
    raise exception using
      errcode = 'P0001',
      message = 'vehicle_not_found:Vehicle not found';
  end if;

  update public.vehicle_assignment_history
  set ended_at = now()
  where traccar_device_id = target_device_id
    and ended_at is null;

  update public.fleet_vehicles
  set organization_id = target_organization_id,
      customer_organization_id = target_customer_organization_id,
      updated_at = now()
  where traccar_device_id = target_device_id
  returning * into updated_vehicle;

  insert into public.vehicle_assignment_history (
    traccar_device_id,
    previous_organization_id,
    current_organization_id,
    previous_responsible_user_id,
    current_responsible_user_id,
    changed_by,
    reason
  )
  values (
    target_device_id,
    current_vehicle.organization_id,
    target_organization_id,
    null,
    responsible_user_id,
    changed_by_user_id,
    nullif(assignment_reason, '')
  );

  return next updated_vehicle;
end;
$$;

revoke all on function public.assert_organization_quota(uuid, text, integer, uuid, bigint)
  from public, anon, authenticated;
revoke all on function public.create_organization_with_plan_and_quota(text, text, uuid, text, text, text, text, text, text, uuid, uuid, boolean, boolean)
  from public, anon, authenticated;
revoke all on function public.create_app_user_with_quota(uuid, uuid, text, text, bigint[], text, jsonb, jsonb, integer, uuid, boolean)
  from public, anon, authenticated;
revoke all on function public.create_fleet_vehicle_with_quota(jsonb, boolean)
  from public, anon, authenticated;
revoke all on function public.upsert_fleet_vehicle_with_quota(jsonb, boolean)
  from public, anon, authenticated;
revoke all on function public.set_fleet_vehicle_organization_with_quota(bigint, uuid, uuid, uuid, uuid, text, boolean)
  from public, anon, authenticated;

grant execute on function public.assert_organization_quota(uuid, text, integer, uuid, bigint)
  to service_role;
grant execute on function public.create_organization_with_plan_and_quota(text, text, uuid, text, text, text, text, text, text, uuid, uuid, boolean, boolean)
  to service_role;
grant execute on function public.create_app_user_with_quota(uuid, uuid, text, text, bigint[], text, jsonb, jsonb, integer, uuid, boolean)
  to service_role;
grant execute on function public.create_fleet_vehicle_with_quota(jsonb, boolean)
  to service_role;
grant execute on function public.upsert_fleet_vehicle_with_quota(jsonb, boolean)
  to service_role;
grant execute on function public.set_fleet_vehicle_organization_with_quota(bigint, uuid, uuid, uuid, uuid, text, boolean)
  to service_role;
