-- Farm Tally cloud storage: paste into Supabase SQL Editor.
-- Every account can only see and modify its own saved farms.
create table if not exists public.farm_tally_data (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  constraint farm_tally_data_valid check (jsonb_typeof(data) = 'object')
);
alter table public.farm_tally_data enable row level security;
revoke all on public.farm_tally_data from anon;
grant select, insert, update, delete on public.farm_tally_data to authenticated;
drop policy if exists "Farm owners can read their data" on public.farm_tally_data;
drop policy if exists "Farm owners can insert their data" on public.farm_tally_data;
drop policy if exists "Farm owners can update their data" on public.farm_tally_data;
drop policy if exists "Farm owners can delete their data" on public.farm_tally_data;
create policy "Farm owners can read their data" on public.farm_tally_data for select to authenticated using ((select auth.uid()) = user_id);
create policy "Farm owners can insert their data" on public.farm_tally_data for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Farm owners can update their data" on public.farm_tally_data for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Farm owners can delete their data" on public.farm_tally_data for delete to authenticated using ((select auth.uid()) = user_id);
-- Update only if the server revision is still the one read by the device.
-- This avoids silently overwriting changes made by another device.
create or replace function public.farm_tally_save(expected_revision bigint, new_data jsonb)
returns table(saved_revision bigint, saved_updated_at timestamptz)
language plpgsql security invoker set search_path = public as $$
declare
  current_rev bigint;
begin
  if auth.uid() is null then
    raise exception 'Sign in required';
  end if;
  if jsonb_typeof(new_data) <> 'object' or jsonb_typeof(new_data -> 'farms') <> 'array' then
    raise exception 'Invalid farm data';
  end if;
  if pg_column_size(new_data) > 1048576 then
    raise exception 'Farm data exceeds the size limit';
  end if;
  -- Lock this user's record for conflict-safe updates.
  select d.revision into current_rev from public.farm_tally_data d
  where d.user_id = auth.uid() for update;
  if not found then
    if expected_revision <> 0 then raise exception 'SYNC_CONFLICT'; end if;
    insert into public.farm_tally_data (user_id, data, revision, updated_at)
    values (auth.uid(), new_data, 1, now());
    return query select d.revision,d.updated_at from public.farm_tally_data d where d.user_id = auth.uid();
    return;
  end if;
  if current_rev <> expected_revision then raise exception 'SYNC_CONFLICT'; end if;
  update public.farm_tally_data
  set data = new_data, revision = current_rev + 1, updated_at = now()
  where user_id = auth.uid();
  return query select d.revision,d.updated_at from public.farm_tally_data d where d.user_id = auth.uid();
end $$;
revoke all on function public.farm_tally_save(bigint,jsonb) from public, anon;
grant execute on function public.farm_tally_save(bigint,jsonb) to authenticated;
