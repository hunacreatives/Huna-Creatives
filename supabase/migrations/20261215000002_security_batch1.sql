-- Security batch 1 (Dec 15 2026). Run in the SQL editor BEFORE pushing the code.

-- 1. Only the owner can change anyone's role or developer flag. Employees
--    editing their own row can only change their profile fields.
--    (The "Users can update own profile" policy had no column limit, so any
--    signed-in user could set their own role to 'owner'.)
create or replace function public.hub_users_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  caller_role text;
  allowed text[] := array[
    'full_name','phone','address','birthday','slack_username','avatar_url',
    'emergency_contact_name','emergency_contact_relationship','emergency_contact_phone',
    'bank_name','bank_account_name','bank_account_number',
    'onboarding_completed','dev_toolbar_hidden','updated_at'
  ];
  patch jsonb;
begin
  -- Service role, cron and the SQL editor have no auth.uid(): allow.
  if auth.uid() is null then return new; end if;

  select role into caller_role from hub_users where id = auth.uid();

  if caller_role = 'owner' then return new; end if;

  if new.role is distinct from old.role or new.is_developer is distinct from old.is_developer then
    raise exception 'Only the owner can change roles';
  end if;

  if caller_role in ('admin', 'hr') then
    if old.role = 'owner' and old.id <> auth.uid() then
      raise exception 'Only the owner can edit the owner account';
    end if;
    return new;
  end if;

  -- Everyone else: keep the old row, take only the allowed profile fields.
  select coalesce(jsonb_object_agg(k, to_jsonb(new) -> k), '{}'::jsonb)
    into patch
    from unnest(allowed) k
   where to_jsonb(new) ? k;
  return jsonb_populate_record(old, patch);
end $$;

drop trigger if exists trg_hub_users_guard on public.hub_users;
create trigger trg_hub_users_guard before update on public.hub_users
  for each row execute function public.hub_users_guard();

-- 2. Scheduled jobs: send the service-role key from Vault instead of the
--    public anon key, so the functions can reject anyone else.
--    (daily-payment-reminders is left alone on purpose: 10 stale reminders
--    would email clients the moment it works. It gets its own step.)
do $$
declare j record; fn text;
begin
  for j in
    select jobid, jobname, command from cron.job
    where jobname in ('remind-attendance','slack-anniversary','check-contract-expiry',
                      'slack-payroll-reminder','task-due-reminder','slack-birthday-check')
  loop
    fn := substring(j.command from 'functions/v1/([a-z0-9-]+)');
    if fn is null then raise notice 'skipped %: no function url', j.jobname; continue; end if;
    perform cron.alter_job(j.jobid, command := format(
      $c$select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'SUPABASE_URL') || '/functions/v1/%s',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'SUPABASE_SERVICE_ROLE_KEY')),
        body := '{}'::jsonb)$c$, fn));
  end loop;
end $$;

-- 3. Payroll PDF auto-save on close: Vault service key (the anon key has been
--    rejected since Aug 21), and fire once per period instead of once per batch.
create or replace function public.save_payroll_report_on_close()
returns trigger language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in
    select distinct n.period_start, n.period_end, n.period_label
      from new_rows n join old_rows o on o.id = n.id
     where n.status = 'closed' and o.status is distinct from 'closed'
  loop
    perform net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'SUPABASE_URL') || '/functions/v1/save-payroll-report',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'SUPABASE_SERVICE_ROLE_KEY')),
      body := jsonb_build_object('period_start', r.period_start, 'period_end', r.period_end, 'period_label', r.period_label));
  end loop;
  return null;
end $$;

drop trigger if exists trg_save_payroll_report_on_close on public.hub_payroll_batches;
create trigger trg_save_payroll_report_on_close
  after update on public.hub_payroll_batches
  referencing old table as old_rows new table as new_rows
  for each statement execute function public.save_payroll_report_on_close();
