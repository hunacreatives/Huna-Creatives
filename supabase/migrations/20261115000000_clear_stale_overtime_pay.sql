-- Keep payroll overtime pay in step with overtime hours.
--
-- Bug (Nov 15 2026, Jesse): the payroll edit dialog saves hub_payouts.overtime_pay,
-- and the payroll page + dashboard total use that saved amount instead of
-- recalculating from hub_daily_hours.overtime_hours. Jesse's row was edited on
-- Nov 5 (1.5h, P249); his 3h OT for Nov 14 was approved later, wrote to
-- hub_daily_hours correctly, but payroll kept showing P249.
--
-- Fix: whenever overtime hours change on a day (OT approval, attendance edits,
-- SQL, anything), clear the saved overtime_pay on that employee's unpaid payout
-- covering the day, so payroll recalculates from hours. The edit dialog writes
-- hours first and saves the payout last, so its own saves still stick.
-- Paid payouts are never touched.

create or replace function public.clear_stale_overtime_pay()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update hub_payouts p
     set overtime_pay = null,
         updated_at = now()
   where p.overtime_pay is not null
     and p.status <> 'paid'
     and (
       (tg_op in ('UPDATE', 'DELETE')
         and p.contractor_id = old.user_id
         and old.date between p.cutoff_start and p.cutoff_end)
       or
       (tg_op in ('INSERT', 'UPDATE')
         and p.contractor_id = new.user_id
         and new.date between p.cutoff_start and p.cutoff_end)
     );
  return null;
end;
$$;

drop trigger if exists trg_clear_stale_ot_pay_ins on public.hub_daily_hours;
create trigger trg_clear_stale_ot_pay_ins
  after insert on public.hub_daily_hours
  for each row
  when (coalesce(new.overtime_hours, 0) <> 0)
  execute function public.clear_stale_overtime_pay();

drop trigger if exists trg_clear_stale_ot_pay_upd on public.hub_daily_hours;
create trigger trg_clear_stale_ot_pay_upd
  after update on public.hub_daily_hours
  for each row
  when (coalesce(old.overtime_hours, 0) <> coalesce(new.overtime_hours, 0)
        or (coalesce(new.overtime_hours, 0) <> 0
            and (old.date <> new.date or old.user_id <> new.user_id)))
  execute function public.clear_stale_overtime_pay();

drop trigger if exists trg_clear_stale_ot_pay_del on public.hub_daily_hours;
create trigger trg_clear_stale_ot_pay_del
  after delete on public.hub_daily_hours
  for each row
  when (coalesce(old.overtime_hours, 0) <> 0)
  execute function public.clear_stale_overtime_pay();
