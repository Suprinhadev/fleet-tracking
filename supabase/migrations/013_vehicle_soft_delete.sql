begin;

alter table public.fleet_vehicles
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid
    references auth.users(id) on delete set null;

create index if not exists fleet_vehicles_deleted_at_idx
  on public.fleet_vehicles (deleted_at)
  where deleted_at is not null;

commit;
