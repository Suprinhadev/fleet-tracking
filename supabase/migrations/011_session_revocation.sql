alter table public.app_profiles
  add column if not exists session_revoked_at timestamptz;

create table if not exists public.app_sessions (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz
);

create index if not exists app_sessions_user_active_idx
  on public.app_sessions (user_id, revoked_at);

alter table public.app_sessions enable row level security;

grant all privileges on table public.app_sessions to service_role;
