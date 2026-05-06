create extension if not exists pgcrypto;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'payg')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null,
  subject text not null default '{{name}}',
  body text not null default E'Hi {{name}},\n\n{{custom_line}}\n\nBest,\n{{sender_name}}',
  columns text[] not null default array['email', 'name', 'custom_line', 'sender_name'],
  from_name text not null default '',
  reply_to text not null default '',
  min_gap_seconds integer not null default 30 check (min_gap_seconds > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.project_recipients (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  email text not null,
  fields jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed')),
  error text,
  message_id text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
before update on public.profiles
for each row
execute function public.set_updated_at();

drop trigger if exists projects_set_updated_at on public.projects;
create trigger projects_set_updated_at
before update on public.projects
for each row
execute function public.set_updated_at();

drop trigger if exists project_recipients_set_updated_at on public.project_recipients;
create trigger project_recipients_set_updated_at
before update on public.project_recipients
for each row
execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id)
  values (new.id)
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row
execute function public.handle_new_user();

alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.project_recipients enable row level security;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own
on public.profiles
for select
using (auth.uid() = id);

drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own
on public.profiles
for insert
with check (auth.uid() = id);

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own
on public.profiles
for update
using (auth.uid() = id)
with check (auth.uid() = id);

drop policy if exists projects_select_own on public.projects;
create policy projects_select_own
on public.projects
for select
using (auth.uid() = user_id);

drop policy if exists projects_insert_own on public.projects;
create policy projects_insert_own
on public.projects
for insert
with check (auth.uid() = user_id);

drop policy if exists projects_update_own on public.projects;
create policy projects_update_own
on public.projects
for update
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists projects_delete_own on public.projects;
create policy projects_delete_own
on public.projects
for delete
using (auth.uid() = user_id);

drop policy if exists recipients_select_own on public.project_recipients;
create policy recipients_select_own
on public.project_recipients
for select
using (
  exists (
    select 1
    from public.projects
    where public.projects.id = public.project_recipients.project_id
      and public.projects.user_id = auth.uid()
  )
);

drop policy if exists recipients_insert_own on public.project_recipients;
create policy recipients_insert_own
on public.project_recipients
for insert
with check (
  exists (
    select 1
    from public.projects
    where public.projects.id = public.project_recipients.project_id
      and public.projects.user_id = auth.uid()
  )
);

drop policy if exists recipients_update_own on public.project_recipients;
create policy recipients_update_own
on public.project_recipients
for update
using (
  exists (
    select 1
    from public.projects
    where public.projects.id = public.project_recipients.project_id
      and public.projects.user_id = auth.uid()
  )
)
with check (
  exists (
    select 1
    from public.projects
    where public.projects.id = public.project_recipients.project_id
      and public.projects.user_id = auth.uid()
  )
);

drop policy if exists recipients_delete_own on public.project_recipients;
create policy recipients_delete_own
on public.project_recipients
for delete
using (
  exists (
    select 1
    from public.projects
    where public.projects.id = public.project_recipients.project_id
      and public.projects.user_id = auth.uid()
  )
);
