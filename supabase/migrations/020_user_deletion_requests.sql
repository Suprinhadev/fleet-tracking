-- Review-only migration. Do not apply without explicit approval.
create table if not exists public.user_deletion_requests (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid not null references auth.users(id),
  target_user_id uuid not null references auth.users(id),
  target_role text not null,
  target_organization_id uuid,
  reason text not null check (length(trim(reason)) between 3 and 500),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint user_deletion_requests_review_check check (
    (status = 'pending' and reviewed_by is null and reviewed_at is null)
    or (status <> 'pending' and reviewed_by is not null and reviewed_at is not null)
  )
);

create unique index if not exists user_deletion_requests_one_pending_idx
  on public.user_deletion_requests (target_user_id) where status = 'pending';
create index if not exists user_deletion_requests_pending_idx
  on public.user_deletion_requests (created_at) where status = 'pending';
alter table public.user_deletion_requests enable row level security;
revoke all on public.user_deletion_requests from public, anon, authenticated;
grant all on public.user_deletion_requests to service_role;

-- Mutation and audit are committed together; Auth synchronization remains external.
create or replace function public.apply_account_lifecycle(
  p_actor uuid, p_target uuid, p_action text, p_until timestamptz,
  p_reason text, p_at timestamptz, p_expected_role text, p_expected_organization uuid
) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  target public.app_profiles%rowtype;
begin
  select * into target from public.app_profiles where user_id = p_target for update;
  if not found or target.role <> p_expected_role
     or target.organization_id is distinct from p_expected_organization then
    return false;
  end if;
  if p_action not in ('block', 'unblock', 'delete', 'restore') then
    raise exception 'invalid lifecycle action';
  end if;
  if (p_action in ('block', 'unblock') and target.deleted_at is not null)
     or (p_action = 'restore' and target.deleted_at is null) then
    return false;
  end if;
  if p_action in ('delete', 'restore') and
     (p_reason is null or length(trim(p_reason)) not between 3 and 500) then
    raise exception 'reason required';
  end if;
  update public.app_profiles set
    disabled = p_action in ('block', 'delete'),
    blocked_until = case when p_action = 'block' then p_until else null end,
    deleted_at = case when p_action = 'delete' then p_at
                      when p_action = 'restore' then null else deleted_at end,
    deleted_by = case when p_action = 'delete' then p_actor
                      when p_action = 'restore' then null else deleted_by end,
    deletion_reason = case when p_action = 'delete' then p_reason
                           when p_action = 'restore' then null else deletion_reason end,
    session_revoked_at = p_at
  where user_id = p_target;
  insert into public.action_audit (action, entity_type, entity_id, user_id, organization_id, details)
  values ('user_' || case p_action when 'block' then 'blocked' when 'unblock' then 'unblocked'
           when 'delete' then 'deleted' else 'restored' end,
          'user', p_target::text, p_actor, target.organization_id,
          jsonb_build_object('reason', p_reason, 'blockedUntil', p_until));
  return true;
end;
$$;

create or replace function public.create_user_deletion_request(
  p_actor uuid, p_target uuid, p_reason text, p_expected_role text, p_expected_organization uuid
) returns uuid
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  target public.app_profiles%rowtype;
  request_id uuid;
begin
  select * into target from public.app_profiles where user_id = p_target for update;
  if not found or target.role <> p_expected_role
     or target.organization_id is distinct from p_expected_organization
     or target.deleted_at is not null then
    return null;
  end if;
  insert into public.user_deletion_requests (requested_by, target_user_id, reason, target_role, target_organization_id)
    values (p_actor, p_target, p_reason, target.role, target.organization_id) returning id into request_id;
  insert into public.action_audit (action, entity_type, entity_id, user_id, organization_id, details)
    values ('user_deletion_requested', 'user', p_target::text, p_actor, target.organization_id,
            jsonb_build_object('requestId', request_id, 'reason', p_reason));
  return request_id;
end;
$$;

create or replace function public.review_user_deletion_request(
  p_request uuid, p_actor uuid, p_approve boolean, p_at timestamptz
) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  request_row public.user_deletion_requests%rowtype;
  target public.app_profiles%rowtype;
begin
  select * into request_row from public.user_deletion_requests where id = p_request for update;
  if not found or request_row.status <> 'pending' then return null; end if;
  select * into target from public.app_profiles where user_id = request_row.target_user_id for update;
  if p_approve then
    if not found or target.deleted_at is not null or request_row.target_user_id = p_actor
       or target.role = 'developer' or target.role <> request_row.target_role
       or target.organization_id is distinct from request_row.target_organization_id then
      return null;
    end if;
    update public.app_profiles set disabled = true, blocked_until = null,
      deleted_at = p_at, deleted_by = p_actor, deletion_reason = request_row.reason,
      session_revoked_at = p_at where user_id = request_row.target_user_id;
  end if;
  update public.user_deletion_requests set status = case when p_approve then 'approved' else 'rejected' end,
    reviewed_by = p_actor, reviewed_at = p_at where id = p_request;
  insert into public.action_audit (action, entity_type, entity_id, user_id, organization_id, details)
    values (case when p_approve then 'user_deletion_approved' else 'user_deletion_rejected' end,
      'user', request_row.target_user_id::text, p_actor, target.organization_id,
      jsonb_build_object('requestId', p_request, 'reason', request_row.reason,
                         'requestedBy', request_row.requested_by));
  return jsonb_build_object('targetUserId', request_row.target_user_id, 'reason', request_row.reason);
end;
$$;

revoke all on function public.apply_account_lifecycle(uuid, uuid, text, timestamptz, text, timestamptz, text, uuid) from public, anon, authenticated;
revoke all on function public.create_user_deletion_request(uuid, uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.review_user_deletion_request(uuid, uuid, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_account_lifecycle(uuid, uuid, text, timestamptz, text, timestamptz, text, uuid) to service_role;
grant execute on function public.create_user_deletion_request(uuid, uuid, text, text, uuid) to service_role;
grant execute on function public.review_user_deletion_request(uuid, uuid, boolean, timestamptz) to service_role;
