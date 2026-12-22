-- Phase 2 Task 2a: deciding an approval from the dashboard.
--
-- The only way to set a decision is this function. It is SECURITY DEFINER so it
-- can write the row, but it first checks the caller is the owner and only ever
-- touches a still-pending approval's decision columns — never the gate itself,
-- and never one already decided. So there is no broad UPDATE policy on the
-- table; reads stay owner-only as before.
create or replace function public.decide_approval(
  approval_id uuid,
  new_decision text,
  from_where text default 'web'
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed integer;
begin
  if not private.is_owner() then
    raise exception 'not authorised';
  end if;
  if new_decision not in ('approved', 'rejected') then
    raise exception 'decision must be approved or rejected';
  end if;
  if from_where not in ('web', 'discord') then
    raise exception 'decided_from must be web or discord';
  end if;

  update public.approvals
     set decision = new_decision,
         decided_at = now(),
         decided_from = from_where
   where id = approval_id
     and decision = 'pending';   -- never re-decide a settled gate

  get diagnostics changed = row_count;
  return changed = 1;
end;
$$;

revoke all on function public.decide_approval(uuid, text, text) from public;
revoke all on function public.decide_approval(uuid, text, text) from anon;
grant execute on function public.decide_approval(uuid, text, text) to authenticated;
