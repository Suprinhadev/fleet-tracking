alter table public.organizations
  add column if not exists archived_at timestamptz,
  add column if not exists archived_by uuid
    references auth.users(id) on delete set null,
  add column if not exists status_before_archive text
    check (status_before_archive in ('active', 'suspended'));

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'organizations_archive_state_consistent'
      and conrelid = 'public.organizations'::regclass
  ) then
    alter table public.organizations
      add constraint organizations_archive_state_consistent
      check (
        (archived_at is null and archived_by is null and status_before_archive is null)
        or (
          archived_at is not null
          and status = 'suspended'
          and status_before_archive is not null
        )
      );
  end if;
end;
$$;

create index if not exists organizations_archived_at_idx
  on public.organizations (archived_at)
  where archived_at is not null;
