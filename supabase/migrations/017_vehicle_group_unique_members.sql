-- Review-only migration. Do not apply until duplicate memberships are resolved.
-- Adds the database-level invariant that a Traccar vehicle belongs to at most one vehicle group.

do $$
declare
  duplicate_count integer;
begin
  select count(*)
  into duplicate_count
  from (
    select traccar_device_id
    from public.vehicle_group_members
    group by traccar_device_id
    having count(*) > 1
  ) duplicates;

  if duplicate_count > 0 then
    raise exception 'Cannot add unique vehicle-group constraint: % vehicles belong to multiple groups',
      duplicate_count;
  end if;
end;
$$;

create unique index if not exists vehicle_group_members_single_group_idx
  on public.vehicle_group_members (traccar_device_id);
