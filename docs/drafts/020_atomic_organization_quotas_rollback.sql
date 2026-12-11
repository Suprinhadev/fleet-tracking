-- Roll back only after 020_atomic_organization_quotas.sql has been applied.
-- Revert backend calls to these RPCs before running this script.
-- The forward migration uses CREATE OR REPLACE; this script cannot restore
-- prior definitions if any of these exact signatures existed beforehand.

begin;

drop function if exists public.create_organization_with_plan_and_quota(
  text, text, uuid, text, text, text, text, text, text, uuid, uuid, boolean, boolean
);
drop function if exists public.create_app_user_with_quota(
  uuid, uuid, text, text, bigint[], text, jsonb, jsonb, integer, uuid, boolean
);
drop function if exists public.create_fleet_vehicle_with_quota(jsonb, boolean);
drop function if exists public.upsert_fleet_vehicle_with_quota(jsonb, boolean);
drop function if exists public.set_fleet_vehicle_organization_with_quota(
  bigint, uuid, uuid, uuid, uuid, text, boolean
);
drop function if exists public.assert_organization_quota(
  uuid, text, integer, uuid, bigint
);

commit;
