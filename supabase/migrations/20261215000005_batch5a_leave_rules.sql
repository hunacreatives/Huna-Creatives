-- Batch 5a (Dec 15 2026): leave decisions are the owner's.
-- HR forwards; only the owner approves or rejects (the UI already worked this
-- way for single requests, but bulk approve skipped it and nothing enforced it).
create or replace function public.hub_time_off_owner_decides()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;  -- service role / SQL editor
  if new.status in ('approved', 'rejected') and new.status is distinct from old.status
     and not exists (select 1 from hub_users where id = auth.uid() and role = 'owner') then
    raise exception 'Only the owner can approve or reject leave. Forward it instead.';
  end if;
  return new;
end $$;

drop trigger if exists trg_hub_time_off_owner_decides on public.hub_time_off;
create trigger trg_hub_time_off_owner_decides before update on public.hub_time_off
  for each row execute function public.hub_time_off_owner_decides();

-- HR's forwarding note was also copied into the employee-visible note.
-- Clear that copy on requests still waiting for the owner.
update hub_time_off set admin_notes = null
where status = 'forwarded' and admin_notes is not null and admin_notes = hr_notes;
