-- Move the owner check out of the public API so it can't be called as /rest/v1/rpc/is_owner.
-- Policies keep working: they reference the function itself, not its schema name.
create schema if not exists private;
alter function public.is_owner() set schema private;

revoke all on function private.is_owner() from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.is_owner() to authenticated;
