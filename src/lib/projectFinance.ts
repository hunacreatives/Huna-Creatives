// One definition of project profit for the dashboard and the revenue page
// (they disagreed: the dashboard counted cancelled projects' full price as
// profit, neither subtracted the employees' project share, and the revenue
// page's month/year filter only changed "collected").

export interface FinanceProject {
  project_type?: string | null;
  status?: string | null;
  contract_price?: number | null;
  hub_project_payments?: { amount: number; paid_at?: string | null }[] | null;
  hub_project_costs?: { amount: number; date?: string | null }[] | null;
  hub_project_contractors?: {
    percentage?: number | null;
    payout_type?: string | null;
    fixed_amount?: number | null;
    exclude_from_payout?: boolean | null;
    hub_project_contractor_payouts?: { amount: number; paid_at?: string | null }[] | null;
  }[] | null;
}

/** Projects that count toward profit: not internal, not cancelled. */
export const countsTowardProfit = (p: FinanceProject) =>
  p.project_type !== 'internal' && p.status !== 'cancelled';

const sum = (rows: { amount: number }[] | null | undefined) =>
  (rows ?? []).reduce((s, r) => s + Number(r.amount || 0), 0);

/**
 * Lifetime profit of one project, same rule as the projects page:
 * earned (contract price, or collected for retainers) − costs − employee share.
 * Employee share per person = their configured cut (fixed fee, or % of the
 * project's profit after costs), or what they've actually been paid if more.
 */
export function projectProfit(p: FinanceProject) {
  const collected = sum(p.hub_project_payments);
  const costs = sum(p.hub_project_costs);
  const earned = p.project_type === 'retainer' ? collected : Number(p.contract_price ?? 0);
  const gross = earned - costs;
  let employeeShare = 0;
  for (const pc of p.hub_project_contractors ?? []) {
    if (pc.exclude_from_payout) continue;
    const cut = pc.payout_type === 'fixed'
      ? Number(pc.fixed_amount ?? 0)
      : Math.max(gross, 0) * (Number(pc.percentage ?? 0) / 100);
    employeeShare += Math.max(cut, sum(pc.hub_project_contractor_payouts));
  }
  return { earned, collected, costs, employeeShare, net: gross - employeeShare };
}

/**
 * Cash profit inside a date range (for "this month / this year"): money
 * collected − costs − employee payouts, each by its own date.
 */
export function cashProfitInRange(projects: FinanceProject[], inRange: (date: string) => boolean) {
  let collected = 0, costs = 0, employeePaid = 0;
  for (const p of projects.filter(countsTowardProfit)) {
    collected += (p.hub_project_payments ?? []).filter(x => x.paid_at && inRange(x.paid_at)).reduce((s, x) => s + Number(x.amount || 0), 0);
    costs += (p.hub_project_costs ?? []).filter(x => x.date && inRange(x.date)).reduce((s, x) => s + Number(x.amount || 0), 0);
    for (const pc of p.hub_project_contractors ?? []) {
      employeePaid += (pc.hub_project_contractor_payouts ?? []).filter(x => x.paid_at && inRange(x.paid_at)).reduce((s, x) => s + Number(x.amount || 0), 0);
    }
  }
  return { collected, costs, employeePaid, net: collected - costs - employeePaid };
}

/** The project relations both pages need to select for these calculations. */
export const PROJECT_FINANCE_SELECT =
  'hub_project_payments(id, amount, paid_at), hub_project_costs(id, amount, date), hub_project_contractors(percentage, payout_type, fixed_amount, exclude_from_payout, hub_project_contractor_payouts(amount, paid_at))';
