-- StreamHub: private channels owned by a verified Kick account.
-- Browser clients never access this table directly. The kick-auth Edge Function
-- verifies the Kick access token and uses the server-side service_role key.

create table if not exists public.channels (
  id uuid primary key default gen_random_uuid(),
  owner_kick_id text not null,
  name text not null check (char_length(name) between 1 and 60),
  url text not null check (url ~* '^https?://'),
  platform text not null check (platform in ('Twitch', 'Kick', 'YouTube', 'W.TV')),
  created_at timestamptz not null default now(),
  unique (owner_kick_id, url)
);

create index if not exists channels_owner_created_idx
  on public.channels (owner_kick_id, created_at desc);

alter table public.channels enable row level security;

revoke all on public.channels from anon, authenticated;
grant all on public.channels to service_role;
