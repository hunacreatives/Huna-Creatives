-- Security batch 3 (Dec 15 2026). Run BEFORE the batch 3 code push.

-- 1. Bell notifications: only owner/admin can create them from the browser.
drop policy if exists "Service role insert notifications" on hub_notifications;
drop policy if exists "Admins insert notifications" on hub_notifications;
create policy "Admins insert notifications" on hub_notifications
  for insert to authenticated
  with check (exists (select 1 from hub_users where id = auth.uid() and role in ('owner', 'admin', 'hr')));

-- 2. Shared-device push leak: one device = one person.
delete from hub_push_subscriptions a
  using hub_push_subscriptions b
  where a.endpoint = b.endpoint and a.id < b.id;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'hub_push_subscriptions_endpoint_key') then
    alter table hub_push_subscriptions add constraint hub_push_subscriptions_endpoint_key unique (endpoint);
  end if;
end $$;

create or replace function public.claim_push_subscription(p_endpoint text, p_p256dh text, p_auth text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not exists (select 1 from hub_users where id = auth.uid()) then
    raise exception 'not a hub user';
  end if;
  insert into hub_push_subscriptions (user_id, endpoint, p256dh, auth, updated_at)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, now())
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, updated_at = now();
end $$;

revoke all on function public.claim_push_subscription(text, text, text) from public, anon;
grant execute on function public.claim_push_subscription(text, text, text) to authenticated;
