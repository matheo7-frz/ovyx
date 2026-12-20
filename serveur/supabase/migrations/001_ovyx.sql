-- OVYX — comptes Discord, essai gratuit de 30 jours, abonnements et clés d'accès
create extension if not exists pgcrypto;

-- Génère une clé du type OVYX-7K2Q-M9XD-4TPA (sans caractères qui se confondent)
create or replace function public.gen_access_key() returns text
language plpgsql volatile as $$
declare
  chars text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  k text := 'OVYX';
  i int; j int;
begin
  for i in 1..3 loop
    k := k || '-';
    for j in 1..4 loop
      k := k || substr(chars, 1 + floor(random() * length(chars))::int, 1);
    end loop;
  end loop;
  return k;
end $$;

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  discord_id text unique,
  discord_name text,
  avatar_url text,
  email text,
  access_key text unique not null default public.gen_access_key(),
  trial_end timestamptz not null default now() + interval '30 days',
  sub_status text,               -- active, on_trial, cancelled, past_due, expired…
  sub_plan text,                 -- mensuel / annuel
  sub_ends timestamptz,          -- date jusqu'à laquelle l'abonnement est payé
  ls_subscription_id text,
  ls_customer_id text,
  created_at timestamptz not null default now()
);

-- Un seul mois gratuit par compte Discord, même si le compte OVYX est supprimé puis recréé
create table public.used_trials (
  discord_id text primary key,
  used_at timestamptz not null default now()
);

create table public.devices (
  profile_id uuid references public.profiles on delete cascade,
  install_id text not null,
  product text not null,
  last_seen timestamptz not null default now(),
  primary key (profile_id, install_id)
);

alter table public.profiles enable row level security;
alter table public.devices enable row level security;
alter table public.used_trials enable row level security;

-- Chaque utilisateur peut seulement lire son propre profil
create policy "lire son profil" on public.profiles for select using (auth.uid() = id);
create policy "voir ses appareils" on public.devices for select using (auth.uid() = profile_id);

-- Création automatique du profil à la première connexion Discord
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  did text := new.raw_user_meta_data->>'provider_id';
  already boolean;
begin
  select exists(select 1 from used_trials where discord_id = did) into already;
  insert into profiles (id, discord_id, discord_name, avatar_url, email, trial_end)
  values (
    new.id, did,
    coalesce(new.raw_user_meta_data->'custom_claims'->>'global_name', new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name'),
    new.raw_user_meta_data->>'avatar_url',
    new.email,
    case when already then now() else now() + interval '30 days' end
  );
  if did is not null then
    insert into used_trials (discord_id) values (did) on conflict do nothing;
  end if;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Nouvelle clé (si l'ancienne a fuité) : déconnecte tous les appareils
create or replace function public.regen_key() returns text
language plpgsql security definer set search_path = public as $$
declare k text;
begin
  k := gen_access_key();
  update profiles set access_key = k where id = auth.uid();
  delete from devices where profile_id = auth.uid();
  return k;
end $$;

revoke all on function public.regen_key() from anon;
grant execute on function public.regen_key() to authenticated;
