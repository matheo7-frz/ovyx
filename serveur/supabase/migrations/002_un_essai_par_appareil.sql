-- Un seul essai gratuit par appareil et par réseau internet (empreintes chiffrées, jamais l'IP en clair)
create table public.trial_marks (
  kind text not null check (kind in ('ip', 'device')),
  hash text not null,
  profile_id uuid not null references public.profiles on delete cascade,
  first_seen timestamptz not null default now(),
  primary key (kind, hash, profile_id)
);
create index trial_marks_hash on public.trial_marks (kind, hash, first_seen);
alter table public.trial_marks enable row level security;

create table public.server_config (name text primary key, value text not null);
alter table public.server_config enable row level security;
insert into public.server_config (name, value) values ('hash_salt', encode(gen_random_bytes(32), 'hex'));

create or replace function public.purge_old_marks() returns void
language sql security definer set search_path = public as $$
  delete from trial_marks where first_seen < now() - interval '365 days';
$$;
revoke all on function public.purge_old_marks() from public, anon, authenticated;
