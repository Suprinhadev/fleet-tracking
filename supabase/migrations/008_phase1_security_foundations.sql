create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid references public.organizations(id),
  name text not null,
  kind text not null
    check (kind in ('platform', 'owner', 'customer', 'individual')),
  status text not null default 'active'
    check (status in ('active', 'suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.app_profiles
  add column if not exists organization_id uuid
  references public.organizations(id);

alter table public.fleet_vehicles
  add column if not exists organization_id uuid
  references public.organizations(id);

alter table public.fleet_vehicles
  add column if not exists chassis text;

alter table public.fleet_vehicles
  add column if not exists sim_phone text;

alter table public.user_devices
  add column if not exists organization_id uuid
  references public.organizations(id);

alter table public.alerts
  add column if not exists organization_id uuid
  references public.organizations(id);

alter table public.notifications
  add column if not exists organization_id uuid
  references public.organizations(id);

alter table public.action_audit
  add column if not exists organization_id uuid
  references public.organizations(id);

create index if not exists app_profiles_organization_idx
  on public.app_profiles (organization_id);

create index if not exists fleet_vehicles_organization_idx
  on public.fleet_vehicles (organization_id);

create index if not exists user_devices_organization_idx
  on public.user_devices (organization_id);

create index if not exists alerts_organization_event_idx
  on public.alerts (organization_id, event_time desc);

create index if not exists notifications_organization_created_idx
  on public.notifications (organization_id, created_at desc);

create index if not exists action_audit_organization_created_idx
  on public.action_audit (organization_id, created_at desc);

alter table public.organizations enable row level security;

drop policy if exists "Developer can read organizations" on public.organizations;
create policy "Developer can read organizations"
  on public.organizations for select
  to authenticated
  using (
    exists (
      select 1
      from public.app_profiles
      where app_profiles.user_id = auth.uid()
        and app_profiles.role = 'developer'
    )
    or exists (
      select 1
      from public.app_profiles
      where app_profiles.user_id = auth.uid()
        and app_profiles.organization_id = organizations.id
    )
  );

drop policy if exists "Users can read own profile" on public.app_profiles;
create policy "Users can read own profile"
  on public.app_profiles for select
  to authenticated
  using (
    auth.uid() = user_id
    or exists (
      select 1
      from public.app_profiles current_profile
      where current_profile.user_id = auth.uid()
        and current_profile.role = 'developer'
    )
  );

drop policy if exists "Developer and owner can read alerts" on public.alerts;
create policy "Developer and owner can read alerts"
  on public.alerts for select
  to authenticated
  using (
    exists (
      select 1
      from public.app_profiles
      where app_profiles.user_id = auth.uid()
        and app_profiles.role = 'developer'
    )
    or (
      exists (
        select 1
        from public.app_profiles
        where app_profiles.user_id = auth.uid()
          and app_profiles.organization_id = alerts.organization_id
      )
      and (
        exists (
          select 1
          from public.app_profiles
          where app_profiles.user_id = auth.uid()
            and app_profiles.role = 'owner'
        )
        or exists (
          select 1
          from public.user_devices
          where user_devices.user_id = auth.uid()
            and user_devices.traccar_device_id = alerts.device_id
        )
      )
    )
  );

drop policy if exists "Organization users can read notifications" on public.notifications;
create policy "Organization users can read notifications"
  on public.notifications for select
  to authenticated
  using (
    exists (
      select 1
      from public.app_profiles
      where app_profiles.user_id = auth.uid()
        and app_profiles.role = 'developer'
    )
    or (
      exists (
        select 1
        from public.app_profiles
        where app_profiles.user_id = auth.uid()
          and app_profiles.organization_id = notifications.organization_id
      )
      and (
        exists (
          select 1
          from public.app_profiles
          where app_profiles.user_id = auth.uid()
            and app_profiles.role = 'owner'
        )
        or exists (
          select 1
          from public.user_devices
          where user_devices.user_id = auth.uid()
            and user_devices.traccar_device_id = notifications.device_id
        )
      )
    )
  );

drop policy if exists "Organization users can read action audit" on public.action_audit;
create policy "Organization users can read action audit"
  on public.action_audit for select
  to authenticated
  using (
    exists (
      select 1
      from public.app_profiles
      where app_profiles.user_id = auth.uid()
        and app_profiles.role = 'developer'
    )
    or (
      exists (
        select 1
        from public.app_profiles
        where app_profiles.user_id = auth.uid()
          and app_profiles.role = 'owner'
          and app_profiles.organization_id = action_audit.organization_id
      )
    )
  );
