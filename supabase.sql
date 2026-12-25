-- StreamHub: общая таблица каналов
create table if not exists public.channels (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  url text not null unique check (url ~* '^https?://'),
  platform text not null check (platform in ('Twitch', 'Kick', 'YouTube', 'W.TV', 'Gosh')),
  created_at timestamptz not null default now()
);

alter table public.channels enable row level security;

grant select, insert on public.channels to anon, authenticated;

drop policy if exists "Channels are visible to everyone" on public.channels;
create policy "Channels are visible to everyone"
on public.channels for select
to anon, authenticated
using (true);

drop policy if exists "Anyone can submit a channel" on public.channels;
create policy "Anyone can submit a channel"
on public.channels for insert
to anon, authenticated
with check (
  char_length(name) between 1 and 60
  and url ~* '^https?://'
  and platform in ('Twitch', 'Kick', 'YouTube', 'W.TV', 'Gosh')
);


-- Разрешить удаление каналов из публичной общей ленты.
grant delete on public.channels to anon, authenticated;

drop policy if exists "Anyone can delete a channel" on public.channels;
create policy "Anyone can delete a channel"
on public.channels for delete
to anon, authenticated
using (true);
