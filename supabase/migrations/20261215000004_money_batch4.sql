-- Money batch 4 (Dec 15 2026). Run BEFORE the batch 4 code push.
-- Only adds columns and tightens what employees can write; today's app keeps working.

-- 1. One payment per verified proof: verifying the same proof twice (two tabs,
--    a retry) can no longer log two payments or send two receipts.
alter table hub_project_payments
  add column if not exists proof_submission_id integer unique
  references hub_payment_proof_submissions(id) on delete set null;

-- 2. Payroll: HR's base-pay edit is saved on the payout (was only in the
--    browser, lost on reload), and a note when HR sends a payslip back.
alter table hub_payouts add column if not exists base_pay_override numeric;
alter table hub_payouts add column if not exists hr_note text;

-- 3. Employees can only submit and edit their own payslip while it is still
--    open (pending/submitted, not in a transfer). They could rewrite the
--    amount at any status before.
drop policy if exists "Contractors can submit own payout" on hub_payouts;
drop policy if exists "Contractors can update own payout" on hub_payouts;
drop policy if exists "Contractors can update own pending payout" on hub_payouts;
drop policy if exists "Employees submit own payout" on hub_payouts;
drop policy if exists "Employees update own open payout" on hub_payouts;

create policy "Employees submit own payout" on hub_payouts for insert to authenticated
  with check (contractor_id = auth.uid() and status = 'submitted' and batch_id is null);

create policy "Employees update own open payout" on hub_payouts for update to authenticated
  using (contractor_id = auth.uid() and status in ('pending', 'submitted') and batch_id is null)
  with check (contractor_id = auth.uid() and status in ('pending', 'submitted') and batch_id is null);

-- HR-owned fields stay HR's: an employee's submit can't touch adjustments,
-- overtime pay, HR's base-pay edit or an amount HR already set.
create or replace function public.hub_payouts_guard_employee()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or is_hub_admin() then return new; end if;
  if tg_op = 'INSERT' then
    new.adjustments := '[]'::jsonb;
    new.overtime_pay := null;
    new.base_pay_override := null;
    new.hr_note := null;
    new.batch_id := null;
    new.approved_at := null;
    new.paid_at := null;
    new.payment_date := null;
  else
    new.adjustments := old.adjustments;
    new.overtime_pay := old.overtime_pay;
    new.base_pay_override := old.base_pay_override;
    new.batch_id := old.batch_id;
    new.approved_at := old.approved_at;
    new.paid_at := old.paid_at;
    new.payment_date := old.payment_date;
    if old.final_payout is not null and old.status = 'pending' then
      new.final_payout := old.final_payout;  -- HR pre-set this payslip's amount
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_hub_payouts_guard_employee on hub_payouts;
create trigger trg_hub_payouts_guard_employee before insert or update on hub_payouts
  for each row execute function public.hub_payouts_guard_employee();
