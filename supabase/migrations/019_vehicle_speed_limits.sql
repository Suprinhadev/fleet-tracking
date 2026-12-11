-- Review-only migration. Do not apply until explicitly approved.
-- Limits are entered in km/h; the API converts them to Traccar knots.

alter table public.fleet_vehicles
  add column if not exists speed_limit_kmh integer
    check (speed_limit_kmh is null or speed_limit_kmh between 1 and 300);

alter table public.vehicle_groups
  add column if not exists speed_limit_kmh integer
    check (speed_limit_kmh is null or speed_limit_kmh between 1 and 300);
