import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import LetterEditor from '@/pages/hub/components/LetterEditor';
import { fmtLetterDate, type HrLetter } from '@/lib/hrLetters';

// The recipient's side of a letter: sign it, then send one written reply.
// Shared by the employee Documents page and the admin Letters page (for
// letters addressed to an admin or HR person).

// A long reply shouldn't be lost to a closed tab: drafts are kept per letter.
const draftKey = (id: string) => `huna-letter-reply:${id}`;
const readReply = (id: string) => { try { return localStorage.getItem(draftKey(id)) ?? ''; } catch { return ''; } };
const saveReply = (id: string, text: string) => {
  try { if (text.trim()) localStorage.setItem(draftKey(id), text); else localStorage.removeItem(draftKey(id)); } catch { /* private mode */ }
};

export default function LetterResponse({ letter, fullName, onDone }: {
  letter: HrLetter;
  fullName: string;
  onDone: (message: string) => void | Promise<void>;
}) {
  const [signName, setSignName] = useState('');
  const [reply, setReply] = useState(() => readReply(letter.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { setSignName(''); setReply(readReply(letter.id)); setError(''); }, [letter.id]);

  const sign = async () => {
    if (!signName.trim()) return;
    setBusy(true); setError('');
    const { error } = await supabase.rpc('sign_hr_letter', { p_letter_id: letter.id, p_signed_name: signName.trim() });
    setBusy(false);
    if (error) { setError(error.message); return; }
    supabase.functions.invoke('notify-hr-letter', { body: { letter_id: letter.id, event: 'signed' } }).catch(console.error);
    await onDone('Signed. Thank you.');
  };

  const sendReply = async () => {
    if (!reply.trim()) return;
    if (!window.confirm('Send your reply? You can only send one, and it can’t be edited after.')) return;
    setBusy(true); setError('');
    const { error } = await supabase.rpc('reply_to_hr_letter', { p_letter_id: letter.id, p_response: reply.trim() });
    setBusy(false);
    if (error) { setError(error.message); return; }
    saveReply(letter.id, '');
    supabase.functions.invoke('notify-hr-letter', { body: { letter_id: letter.id, event: 'reply' } }).catch(console.error);
    await onDone('Reply sent.');
  };

  const canSign = letter.signature_required && !letter.signed_at;
  const canReply = !letter.responded_at && (!letter.signature_required || !!letter.signed_at);

  return (
    <>
      {canSign && (
        <div className="mt-6 bg-gray-50 rounded-xl p-5">
          <p className="text-sm font-semibold text-gray-900">Sign to confirm you received this letter</p>
          <p className="text-xs text-gray-500 mt-1">Signing confirms you've received and read it. It doesn't mean you agree with everything in it. You can say so in your reply.</p>
          <div className="flex flex-wrap gap-2 mt-4">
            <input value={signName} onChange={e => setSignName(e.target.value)} placeholder={`Type your full name (${fullName})`}
              className="flex-1 min-w-[220px] border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white" />
            <button onClick={sign} disabled={busy || !signName.trim()} className="px-4 py-2 text-sm font-medium bg-[#FF6B35] text-white rounded-lg hover:bg-[#e55a24] disabled:opacity-40 cursor-pointer">
              {busy ? 'Signing…' : 'Sign'}
            </button>
          </div>
          {signName.trim() && <p style={{ fontFamily: "'Dancing Script', cursive" }} className="text-2xl text-gray-800 mt-3">{signName}</p>}
        </div>
      )}

      {canReply && (
        <div className="mt-8">
          <div className="flex flex-wrap items-end justify-between gap-2 mb-3">
            <div>
              <p className="text-base font-semibold text-gray-900">Your reply</p>
              <p className="text-sm text-gray-500 mt-0.5">
                {letter.reply_by ? `Please reply by ${fmtLetterDate(letter.reply_by)}. ` : ''}It goes to the people on this letter. You can send one reply.
              </p>
            </div>
            <p className="text-xs text-gray-400">Draft saves as you type</p>
          </div>
          <LetterEditor
            key={letter.id}
            value={reply}
            onChange={v => { setReply(v); saveReply(letter.id, v); }}
            minHeight={300}
            placeholder="Write your reply. Use the toolbar for bold, headings and lists."
          />
          <div className="flex items-center justify-end gap-3 mt-4">
            <button onClick={sendReply} disabled={busy || !reply.trim()}
              className="flex items-center gap-2 px-6 py-3 text-[15px] font-semibold bg-[#FF6B35] text-white rounded-xl hover:bg-[#e55a24] disabled:opacity-40 disabled:cursor-default cursor-pointer">
              <i className="ri-send-plane-fill" /> {busy ? 'Sending…' : 'Send reply'}
            </button>
          </div>
        </div>
      )}

      {error && <p className="text-sm text-red-600 mt-3">{error}</p>}
    </>
  );
}
