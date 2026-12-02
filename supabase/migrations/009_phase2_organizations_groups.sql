alter table public.organizations
  add column if not exists contact_name text,
  add column if not exists email text,
  add column if not exists phone text,
  add column if not exists nuit text,
  add column if not exists logo_url text,
  add column if not exists settings jsonb not null default '{}'::jsonb,
  add column if not exists updated_at timestamptz not null default now();

alter table public.fleet_vehicles
  add column if not exists customer_organization_id uuid
    references public.organizations(id),
  add column if not exists chassis text,
  add column if not exists sim_phone text,
  add column if not exists registration_status text not null default 'active'
    check (registration_status in ('active', 'inactive', 'suspended'));

create table if not exists public.vehicle_groups (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, name)
);

create table if not exists public.vehicle_group_members (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  group_id uuid not null references public.vehicle_groups(id) on delete cascade,
  traccar_device_id bigint not null,
  created_at timestamptz not null default now(),
  primary key (group_id, traccar_device_id)
);

create table if not exists public.vehicle_assignment_history (
  id bigint generated always as identity primary key,
  traccar_device_id bigint not null,
  previous_organization_id uuid references public.organizations(id),
  current_organization_id uuid references public.organizations(id),
  previous_responsible_user_id uuid references auth.users(id),
  current_responsible_user_id uuid references auth.users(id),
  changed_by uuid references auth.users(id),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  reason text,
  created_at timestamptz not null default now()
);

create index if not exists vehicle_groups_organization_idx
  on public.vehicle_groups (organization_id);

create index if not exists vehicle_group_members_device_idx
  on public.vehicle_group_members (traccar_device_id);

create index if not exists vehicle_assignment_history_device_idx
  on public.vehicle_assignment_history (traccar_device_id, created_at desc);

alter table public.vehicle_groups enable row level security;
alter table public.vehicle_group_members enable row level security;
alter table public.vehicle_assignment_history enable row level security;

drop policy if exists "Developer or organization owner can read vehicle groups"
  on public.vehicle_groups;
create policy "Developer or organization owner can read vehicle groups"
  on public.vehicle_groups for select
  to authenticated
  using (
    exists (
      select 1 from public.app_profiles
      where app_profiles.user_id = auth.uid()
        and app_profiles.role = 'developer'
    )
    or exists (
      select 1 from public.app_profiles
      where app_profiles.user_id = auth.uid()
        and app_profiles.role = 'owner'
        and app_profiles.organization_id = vehicle_groups.organization_id
    )
  );

drop policy if exists "Developer or organization owner can manage vehicle groups"
  on public.vehicle_groups;
create policy "Developer or organization owner can manage vehicle groups"
  on public.vehicle_groups for all
  to authenticated
  using (
    exists (
      select 1 from public.app_profiles
      where app_profiles.user_id = auth.uid()
        and app_profiles.role = 'developer'
    )
    or exists (
      select 1 from public.app_profiles
      where app_profiles.user_id = auth.uid()
        and app_profiles.role = 'owner'
        and app_profiles.organization_id = vehicle_groups.organization_id
    )
  )
  with check (
    exists (
      select 1 from public.app_profiles
      where app_profiles.user_id = auth.uid()
        and app_profiles.role = 'developer'
    )
    or exists (
      select 1 from public.app_profiles
      where app_profiles.user_id = auth.uid()
        and app_profiles.role = 'owner'
        and app_profiles.organization_id = vehicle_groups.organization_id
    )
  );

grant all privileges on table
  public.organizations,
  public.vehicle_groups,
  public.vehicle_group_members,
  public.vehicle_assignment_history
to service_role;
