// HR letter emails: the letter itself (to the employee, with CC/BCC), and the
// heads-up to HR when the employee signs or replies.
import { details, esc, hunaEmail, label, p, PANEL, renderLetter } from '../_shared/emailLayout.ts';

export const LETTER_URL = (id: string) => `https://www.hunacreatives.com/hub/contractor/documents?letter=${id}`;
export const ADMIN_LETTER_URL = (id: string) => `https://www.hunacreatives.com/hub/admin/letters?letter=${id}`;

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-15" → "Tue, Dec 15" */
export function fmtDay(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  return `${DAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

export interface Letter {
  id: string;
  subject: string;
  body: string;
  cc: string[];
  sender_name: string;
  signature_required: boolean;
  reply_by: string | null;
  signed_name: string | null;
  signed_at: string | null;
  response: string | null;
}

// Letters run long, so they're set a size down from the usual email body (15px / 17px).
const smaller = (html: string) => html.replace(/font-size:15px/g, 'font-size:14px').replace(/font-size:17px/g, 'font-size:15px');

/** The letter in full, so the employee has it in their inbox as well as in Sentro. */
export function letterEmail(l: Letter): string {
  const ask = l.signature_required
    ? `Please open this letter in Sentro and sign it to confirm you've received it. Signing confirms receipt; it doesn't mean you agree with everything in it.`
    : `This letter is saved in Sentro under Documents.`;
  const reply = l.reply_by
    ? ` Send your written reply in Sentro by <strong>${esc(fmtDay(l.reply_by))}</strong>.`
    : ' You can reply to it in writing in Sentro.';
  return hunaEmail({
    title: l.subject,
    preheader: `A letter from ${l.sender_name}`,
    align: 'left',
    body: [
      smaller(renderLetter(l.body)),
      `<div style="margin:28px 0 0;padding-top:20px;border-top:1px solid #ebe1d6"></div>`,
      p(`${ask}${reply}`, { small: true }),
    ].join(''),
    buttons: [{ label: l.signature_required ? 'Sign and reply in Sentro' : 'Reply in Sentro', url: LETTER_URL(l.id) }],
    note: 'This letter is also saved in Sentro under Documents.',
  });
}

/** To the people CC'd (or whoever sent it): the employee signed or replied. */
export function letterUpdateEmail(l: Letter, employeeName: string, event: 'signed' | 'reply'): string {
  const signed = event === 'signed';
  return hunaEmail({
    title: `${employeeName} ${signed ? 'signed' : 'replied to'}: ${l.subject}`,
    heading: signed ? 'Letter signed' : 'Reply received',
    align: 'left',
    body: [
      p(signed
        ? `${esc(employeeName)} signed the letter <strong>${esc(l.subject)}</strong> to acknowledge receipt.`
        : `${esc(employeeName)} replied to the letter <strong>${esc(l.subject)}</strong>.`),
      details([
        ['Signed', l.signed_at ? `${esc(l.signed_name)}, ${esc(fmtDay(l.signed_at.slice(0, 10)))}` : 'Not yet'],
        ['Reply due', l.reply_by ? esc(fmtDay(l.reply_by)) : false],
      ]),
      !signed && l.response ? label('Their reply') + `<div style="margin:0 0 20px;padding:18px 22px;background:${PANEL};border-radius:10px">${smaller(renderLetter(l.response))}</div>` : '',
    ].join(''),
    buttons: [{ label: 'Open in Sentro', url: ADMIN_LETTER_URL(l.id) }],
    note: `You're getting this because you were copied on this letter.`,
  });
}
