// Payslip reminder email: sent with the Slack DM when a contractor logs off on
// the last shift of a pay period and hasn't submitted their payslip yet.
import { esc, hunaEmail, p } from '../_shared/emailLayout.ts';
import { EMPLOYEE_NOTE, PAYOUTS_URL } from '../_shared/employeeEmails.ts';

export function payslipReminderEmail(o: { firstName: string; periodLabel: string; opensOn?: string }): string {
  return hunaEmail({
    title: `Submit your payslip for ${o.periodLabel}`,
    preheader: 'Your last shift for this pay period is done.',
    heading: 'Time to submit your payslip',
    body: [
      p(`Hi ${esc(o.firstName)}, that was your last shift for the <strong>${esc(o.periodLabel)}</strong> pay period. Please submit your payslip in Sentro so it goes into this payroll.`),
      ...(o.opensOn ? [p(`The Submit button opens on ${esc(o.opensOn)}.`, { small: true, muted: true })] : []),
    ].join(''),
    buttons: [{ label: 'Submit payslip', url: PAYOUTS_URL }],
    note: EMPLOYEE_NOTE,
  });
}
