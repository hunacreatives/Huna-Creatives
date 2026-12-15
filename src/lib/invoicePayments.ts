import { supabase } from '@/lib/supabase';

/**
 * Applies a received payment to a project's open invoices (Invoice Log), so
 * the dashboard's outstanding total reflects money already in.
 *
 * - Payment-reminder rows are copies of a reminder email, not invoices: never
 *   paid down here (they double-counted outstanding before).
 * - Resends duplicate rows per invoice, so rows are grouped by invoice number
 *   (newest balance wins) and a payment is applied once per invoice.
 * - `preferInvoiceNumber` (the invoice the client paid) is paid first, then the
 *   oldest open invoices. A partial payment lowers the balance; centavo dust
 *   doesn't keep an invoice open.
 */
export async function applyPaymentToInvoices(
  projectId: number,
  amount: number,
  preferInvoiceNumber?: string | null,
): Promise<{ settled: string[]; reduced: string[] }> {
  const result = { settled: [] as string[], reduced: [] as string[] };
  if (!projectId || !(amount > 0)) return result;

  const { data: openRows, error } = await supabase.from('hub_invoice_log')
    .select('id, invoice_number, balance, source')
    .eq('project_id', projectId)
    .eq('settled', false)
    .gt('balance', 0)
    .order('sent_at', { ascending: true });
  if (error) throw error;

  const groups = new Map<string, { ids: number[]; invoice_number: string; balance: number }>();
  for (const row of openRows ?? []) {
    if (row.source === 'payment_reminder') continue;
    const key = row.invoice_number || `row-${row.id}`;
    const g = groups.get(key);
    if (g) { g.ids.push(row.id); g.balance = Number(row.balance); }
    else groups.set(key, { ids: [row.id], invoice_number: row.invoice_number, balance: Number(row.balance) });
  }
  const ordered = [...groups.values()].sort((a, b) =>
    (a.invoice_number === preferInvoiceNumber ? -1 : 0) - (b.invoice_number === preferInvoiceNumber ? -1 : 0));

  let remaining = amount;
  for (const inv of ordered) {
    if (remaining <= 0) break;
    const applied = Math.min(remaining, inv.balance);
    remaining -= applied;
    const newBalance = inv.balance - applied;
    const settledNow = newBalance <= 0.5;
    const { error: updErr } = await supabase.from('hub_invoice_log').update({
      balance: settledNow ? 0 : newBalance,
      ...(settledNow ? { settled: true, settled_at: new Date().toISOString() } : {}),
    }).in('id', inv.ids);
    if (updErr) throw updErr;
    (settledNow ? result.settled : result.reduced).push(inv.invoice_number);
  }
  return result;
}
