import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { supabase } from '@/lib/supabase';
import HrLetterDocument from '@/pages/hub/components/HrLetterDocument';
import LetterEditor from '@/pages/hub/components/LetterEditor';
import { fmtLetterDate, type HrLetter } from '@/lib/hrLetters';

// A long reply shouldn't be lost to a closed tab: drafts are kept per letter.
const draftKey = (id: string) => `huna-letter-reply:${id}`;
const readReply = (id: string) => { try { return localStorage.getItem(draftKey(id)) ?? ''; } catch { return ''; } };
const saveReply = (id: string, text: string) => {
  try { if (text.trim()) localStorage.setItem(draftKey(id), text); else localStorage.removeItem(draftKey(id)); } catch { /* private mode */ }
};

// Letters from HR on the employee's Documents page: open ones on top until they
// sign and reply. ?letter=<id> (from the email, bell or Slack) opens one directly.
export default function HrLetters({ userId, fullName, onToast }: { userId: string; fullName: string; onToast: (m: string) => void }) {
  const [params, setParams] = useSearchParams();
  const [letters, setLetters] = useState<HrLetter[]>([]);
  const [signName, setSignName] = useState('');
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const openId = params.get('letter');
  const open = letters.find(l => l.id === openId) ?? null;

  const load = async () => {
    const { data } = await supabase.from('hub_hr_letters').select('*')
      .eq('contractor_id', userId).order('created_at', { ascending: false });
    setLetters((data as HrLetter[]) ?? []);
  };
  useEffect(() => { load(); }, [userId]);
  useEffect(() => { setSignName(''); setReply(openId ? readReply(openId) : ''); setError(''); }, [openId]);

  const close = () => { params.delete('letter'); setParams(params); };

  // Escape closes the letter.
  useEffect(() => {
    if (!openId) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { params.delete('letter'); setParams(params); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openId, params, setParams]);

  const sign = async () => {
    if (!open || !signName.trim()) return;
    setBusy(true); setError('');
    const { error } = await supabase.rpc('sign_hr_letter', { p_letter_id: open.id, p_signed_name: signName.trim() });
    setBusy(false);
    if (error) { setError(error.message); return; }
    supabase.functions.invoke('notify-hr-letter', { body: { letter_id: open.id, event: 'signed' } }).catch(console.error);
    await load();
    onToast('Signed. Thank you.');
  };

  const sendReply = async () => {
    if (!open || !reply.trim()) return;
    if (!window.confirm('Send your reply? You can only send one, and it can’t be edited after.')) return;
    setBusy(true); setError('');
    const { error } = await supabase.rpc('reply_to_hr_letter', { p_letter_id: open.id, p_response: reply.trim() });
    setBusy(false);
    if (error) { setError(error.message); return; }
    saveReply(open.id, '');
    supabase.functions.invoke('notify-hr-letter', { body: { letter_id: open.id, event: 'reply' } }).catch(console.error);
    await load();
    onToast('Reply sent.');
  };

  if (!letters.length) return null;

  const needsAction = (l: HrLetter) => (l.signature_required && !l.signed_at) || (!!l.reply_by && !l.responded_at);
  const pending = letters.filter(needsAction);
  const done = letters.filter(l => !needsAction(l));
  const canSign = open && open.signature_required && !open.signed_at;
  const canReply = open && !open.responded_at && (!open.signature_required || !!open.signed_at);

  return (
    <div className="space-y-3">
      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Letters</p>
      {pending.map(l => (
        <div key={l.id} className="bg-white rounded-xl border border-[#FF6B35]/20 p-5 shadow-sm flex items-start gap-4">
          <div className="w-10 h-10 rounded-xl bg-[#FF6B35]/10 flex items-center justify-center flex-shrink-0">
            <i className="ri-mail-open-line text-[#FF6B35] text-lg" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-gray-900 text-sm">{l.subject}</p>
            <p className="text-xs text-gray-400 mt-0.5">
              From {l.sender_name} · {fmtLetterDate(l.created_at)}{l.reply_by ? ` · reply by ${fmtLetterDate(l.reply_by)}` : ''}
            </p>
            <button onClick={() => setParams({ letter: l.id })} className="mt-4 flex items-center gap-1.5 text-sm bg-[#FF6B35] text-white px-4 py-2 rounded-lg hover:bg-[#e55a24] cursor-pointer font-medium">
              <i className="ri-eye-line" /> {l.signature_required && !l.signed_at ? 'Read and sign' : 'Read and reply'}
            </button>
          </div>
        </div>
      ))}
      {done.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-100 divide-y divide-gray-50">
          {done.map(l => (
            <button key={l.id} onClick={() => setParams({ letter: l.id })} className="w-full text-left flex items-center gap-3 px-4 py-3.5 hover:bg-gray-50 cursor-pointer">
              <i className="ri-checkbox-circle-fill text-emerald-500 text-lg flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-gray-700 truncate">{l.subject}</p>
                <p className="text-xs text-gray-400">From {l.sender_name} · {fmtLetterDate(l.created_at)}</p>
              </div>
              <span className="text-xs text-gray-400 flex items-center gap-1 flex-shrink-0"><i className="ri-eye-line" /> View</span>
            </button>
          ))}
        </div>
      )}

      {open && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-stretch sm:items-center justify-center sm:p-6" onClick={close}>
          <div className="bg-white w-full sm:max-w-4xl sm:rounded-2xl shadow-xl flex flex-col max-h-full sm:max-h-[94vh]" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
              <p className="text-sm font-medium text-gray-500">Letter from {open.sender_name}</p>
              <button onClick={close} className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 cursor-pointer" aria-label="Close"><i className="ri-close-line text-lg" /></button>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-6">
              <HrLetterDocument letter={open} recipientName={fullName} />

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
                        {open.reply_by ? `Please reply by ${fmtLetterDate(open.reply_by)}. ` : ''}It goes to the people on this letter. You can send one reply.
                      </p>
                    </div>
                    <p className="text-xs text-gray-400">Draft saves as you type</p>
                  </div>
                  <LetterEditor
                    key={open.id}
                    value={reply}
                    onChange={v => { setReply(v); saveReply(open.id, v); }}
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
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
