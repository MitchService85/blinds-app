-- One request to learn which tables have anything new, instead of one empty
-- pull per table. An open phone checks every 15 seconds; with fourteen tables
-- that was ~3,400 requests an hour per phone to learn, nearly every time,
-- that nothing had changed.
--
-- `cursors` is the device's pull cursor per table, {"units": {"at": "...",
-- "id": "..."}, ...}. A table is returned when it holds a row past its cursor
-- — the same test the pull itself applies (synced_at > at, or the same
-- instant and a later id) — so skipping a table this leaves out loses nothing.
--
-- SECURITY INVOKER on purpose: every table's row-level security applies, so
-- the answer is about the caller's own company's rows and nobody else's.
create or replace function sync_changed(cursors jsonb)
returns text[]
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  t text;
  at_ timestamptz;
  id_ uuid;
  hit boolean;
  changed text[] := '{}';
begin
  foreach t in array array[
    'companies', 'memberships', 'projects', 'invoices', 'floors', 'units',
    'windows', 'photos', 'exports', 'project_shares', 'deficiencies', 'trips',
    'fix_batches', 'fix_items'
  ] loop
    at_ := coalesce((cursors -> t ->> 'at')::timestamptz, 'epoch'::timestamptz);
    id_ := nullif(cursors -> t ->> 'id', '')::uuid;
    if id_ is null then
      execute format('select exists (select 1 from %I where synced_at > $1)', t)
        into hit using at_;
    else
      execute format(
        'select exists (select 1 from %I where synced_at > $1 or (synced_at = $1 and id > $2))', t)
        into hit using at_, id_;
    end if;
    if hit then changed := changed || t; end if;
  end loop;
  return changed;
end;
$$;

revoke all on function sync_changed(jsonb) from public;
grant execute on function sync_changed(jsonb) to authenticated;
