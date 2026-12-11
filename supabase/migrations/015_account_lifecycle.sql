alter table public.app_profiles
  add column if not exists blocked_until timestamptz,
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid
    references auth.users(id) on delete set null,
  add column if not exists deletion_reason text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'app_profiles_deletion_reason_required'
      and conrelid = 'public.app_profiles'::regclass
  ) then
    alter table public.app_profiles
      add constraint app_profiles_deletion_reason_required
      check (
        deleted_at is null
        or (deletion_reason is not null and length(trim(deletion_reason)) > 0)
      );
  end if;
end;
$$;

create index if not exists app_profiles_deleted_at_idx
  on public.app_profiles (deleted_at)
  where deleted_at is not null;
