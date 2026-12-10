-- Toronto Passport schema. Paste into the Supabase SQL editor and run.

create table if not exists public.stamps (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  neighbourhood_id int not null check (neighbourhood_id between 1 and 200),
  tip text check (char_length(tip) <= 140),
  created_at timestamptz not null default now(),
  primary key (user_id, neighbourhood_id)
);

alter table public.stamps enable row level security;

create policy "Anyone can see stamps"
  on public.stamps for select
  to anon, authenticated
  using (true);

create policy "Explorers add their own stamps"
  on public.stamps for insert
  to authenticated
  with check (user_id = auth.uid());

create policy "Explorers remove their own stamps"
  on public.stamps for delete
  to authenticated
  using (user_id = auth.uid());

alter publication supabase_realtime add table public.stamps;
