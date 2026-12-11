create table if not exists public.permission_presets (
  code text primary key check (code in ('consulta', 'operacional', 'completo')),
  name text not null,
  permissions jsonb not null,
  playback_max_days integer not null default 0 check (playback_max_days >= 0),
  created_at timestamptz not null default now()
);

insert into public.permission_presets (code, name, permissions, playback_max_days)
values
  ('consulta', 'Consulta', '["map.view","vehicles.view","alerts.view","trips.view"]'::jsonb, 0),
  ('operacional', 'Operacional', '["map.view","vehicles.view","playback.view","trips.view","alerts.view","reports.view","geofences.view"]'::jsonb, 7),
  ('completo', 'Completo', '["map.view","vehicles.view","vehicles.create","vehicles.edit","vehicles.export","playback.view","trips.view","trips.export","alerts.view","alerts.acknowledge","alerts.export","reports.view","reports.export","geofences.view","geofences.create","geofences.edit","geofences.delete","groups.view","groups.create","groups.edit","groups.manage","audit.view"]'::jsonb, 30)
on conflict (code) do update set
  name = excluded.name,
  permissions = excluded.permissions,
  playback_max_days = excluded.playback_max_days;

create table if not exists public.plans (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  status text not null default 'active' check (status in ('active', 'inactive')),
  modules jsonb not null default '[]'::jsonb,
  limits jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.plans (code, name, status, modules, limits)
values
  ('consulta', 'Plano Consulta', 'active',
   '["map","vehicles","alerts","trips"]'::jsonb,
   '{"vehicles":25,"organizations":1,"users":5,"playbackDays":0,"exports":false}'::jsonb),
  ('operacional', 'Plano Operacional', 'active',
   '["map","vehicles","playback","trips","alerts","reports","geofences"]'::jsonb,
   '{"vehicles":100,"organizations":5,"users":25,"playbackDays":7,"exports":false}'::jsonb),
  ('completo', 'Plano Completo', 'active',
   '["map","vehicles","playback","trips","alerts","reports","geofences","groups","users","audit"]'::jsonb,
   '{"vehicles":500,"organizations":50,"users":100,"playbackDays":30,"exports":true}'::jsonb)
on conflict (code) do nothing;

create table if not exists public.organization_plans (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  plan_id uuid not null references public.plans(id),
  assigned_by uuid references auth.users(id),
  assigned_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_permissions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  preset text references public.permission_presets(code),
  permissions jsonb not null default '[]'::jsonb,
  playback_max_days integer not null default 0 check (playback_max_days >= 0),
  sensitive_permissions jsonb not null default '[]'::jsonb,
  updated_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists organization_plans_plan_idx
  on public.organization_plans (plan_id);

alter table public.permission_presets enable row level security;
alter table public.plans enable row level security;
alter table public.organization_plans enable row level security;
alter table public.user_permissions enable row level security;

drop policy if exists "Developers can manage plans"
  on public.plans;
create policy "Developers can manage plans"
  on public.plans for all
  to authenticated
  using (
    exists (
      select 1 from public.app_profiles
      where app_profiles.user_id = auth.uid()
        and app_profiles.role = 'developer'
    )
  )
  with check (
    exists (
      select 1 from public.app_profiles
      where app_profiles.user_id = auth.uid()
        and app_profiles.role = 'developer'
    )
  );

drop policy if exists "Users can read permission presets"
  on public.permission_presets;
create policy "Users can read permission presets"
  on public.permission_presets for select
  to authenticated
  using (true);

drop policy if exists "Users can read own permissions"
  on public.user_permissions;
create policy "Users can read own permissions"
  on public.user_permissions for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Developer and owner organization can read organization plans"
  on public.organization_plans;
create policy "Developer and owner organization can read organization plans"
  on public.organization_plans for select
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
        and app_profiles.organization_id = organization_plans.organization_id
    )
  );

grant all privileges on table
  public.permission_presets,
  public.plans,
  public.organization_plans,
  public.user_permissions
to service_role;
