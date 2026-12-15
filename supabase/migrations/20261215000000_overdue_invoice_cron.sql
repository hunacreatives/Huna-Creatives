-- Daily overdue-invoice check for the owner, 8:05 AM Manila (00:05 UTC).
-- Uses the service-role key from Vault (same secrets as publish-scheduled-announcements).
select cron.unschedule('check-overdue-invoices')
where exists (select 1 from cron.job where jobname = 'check-overdue-invoices');

select cron.schedule(
  'check-overdue-invoices',
  '5 0 * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'SUPABASE_URL') || '/functions/v1/check-overdue-invoices',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'SUPABASE_SERVICE_ROLE_KEY')
    ),
    body := '{}'::jsonb
  )
  $$
);
