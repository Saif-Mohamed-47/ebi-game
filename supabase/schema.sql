-- Shared room state persistence across Vercel serverless instances.
-- Run this once in the Supabase Dashboard -> SQL Editor if using Supabase DB persistence.

create table if not exists public.ebi_rooms (
  code text primary key,
  state_json jsonb not null,
  last_touched bigint not null,
  voting_started_at bigint null,
  voting_closed boolean not null default false,
  expires_at bigint not null
);

-- Run this once in Supabase SQL Editor if upgrading an existing deployment for 1vs1 Duel persistence:
alter table public.ebi_rooms add column if not exists duel_private jsonb null;

create index if not exists ebi_rooms_expires_at_idx on public.ebi_rooms (expires_at);

alter table public.ebi_rooms enable row level security;

-- NOTE: Only public/scrubbed room state (never solution/culpritId pre-reveal) is stored in ebi_rooms,
-- and mutations are authorized by server-signed HMAC room tokens before touching this table.
do $$
begin
  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'ebi_rooms' and policyname = 'ebi_rooms_rw'
  ) then
    create policy ebi_rooms_rw on public.ebi_rooms
      for all
      using (true)
      with check (true);
  end if;
end $$;
