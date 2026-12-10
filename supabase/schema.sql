-- Toronto Passport schema. Paste into the Supabase SQL editor and run. Safe to re-run.

create table if not exists public.stamps (
  user_id uuid not null
    default auth.uid()
    references auth.users
    on delete cascade,
  neighbourhood_id int not null
    check (neighbourhood_id
      between 1 and 200),
  tip text
    check (char_length(tip) <= 140),
  created_at timestamptz
    not null default now(),
  primary key
    (user_id, neighbourhood_id)
);

alter table public.stamps
  enable row level security;

drop policy if exists "read"
  on public.stamps;
create policy "read"
  on public.stamps for select
  to anon, authenticated
  using (true);

drop policy if exists "insert own"
  on public.stamps;
create policy "insert own"
  on public.stamps for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "delete own"
  on public.stamps;
create policy "delete own"
  on public.stamps for delete
  to authenticated
  using (user_id = auth.uid());

alter publication supabase_realtime
  add table public.stamps;

grant select on public.stamps
  to anon, authenticated;
grant insert, delete on public.stamps
  to authenticated;
