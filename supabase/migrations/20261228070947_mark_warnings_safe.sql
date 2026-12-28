-- Go live: before the merge
-- A database warning the owner marks safe. It leaves Home and stops counting towards
-- its project's status. The nightly check never writes this column, so the mark stays
-- for as long as the warning is open, and goes with the row once it is cleared.
alter table public.database_warnings add column safe_at timestamptz;

create function public.set_warnings_safe(warnings uuid[], safe boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_owner_verified() is not true then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  update public.database_warnings w
     set safe_at = case when set_warnings_safe.safe then coalesce(w.safe_at, now()) end
   where w.id = any (set_warnings_safe.warnings);
end $$;
revoke all on function public.set_warnings_safe(uuid[], boolean) from public, anon, authenticated;
grant execute on function public.set_warnings_safe(uuid[], boolean) to authenticated;

alter function public.touch_updated_at() set search_path = '';
