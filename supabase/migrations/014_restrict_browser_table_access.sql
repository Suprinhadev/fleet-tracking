begin;

do $$
declare
  target_table text;
  policy_record record;
begin
  for target_table in
    select unnest(array[
      'app_profiles',
      'app_sessions',
      'action_audit',
      'alerts',
      'fleet_vehicles',
      'notification_deliveries',
      'notifications',
      'organization_plans',
      'organizations',
      'permission_presets',
      'plans',
      'user_devices',
      'user_permissions',
      'vehicle_assignment_history',
      'vehicle_group_members',
      'vehicle_groups'
    ]::text[])
  loop
    execute format(
      'alter table public.%I enable row level security',
      target_table
    );
    execute format(
      'revoke all privileges on table public.%I from public, anon, authenticated',
      target_table
    );

    for policy_record in
      select policyname
      from pg_policies
      where schemaname = 'public'
        and tablename = target_table
    loop
      execute format(
        'drop policy %I on public.%I',
        policy_record.policyname,
        target_table
      );
    end loop;
  end loop;
end
$$;

revoke all privileges on all sequences in schema public
  from public, anon, authenticated;

commit;
