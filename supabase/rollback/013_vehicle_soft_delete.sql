begin;

drop index if exists public.fleet_vehicles_deleted_at_idx;

alter table public.fleet_vehicles
  drop column if exists deleted_by,
  drop column if exists deleted_at;

commit;
