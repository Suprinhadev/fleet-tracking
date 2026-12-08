-- Review only. Do not apply without explicit authorization and a backup.
create table if not exists public.geofence_organizations (
  traccar_geofence_id bigint primary key check (traccar_geofence_id > 0),
  organization_id uuid not null references public.organizations(id),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.geofence_organizations enable row level security;
revoke all on public.geofence_organizations from public, anon, authenticated;
grant all on public.geofence_organizations to service_role;
