import { useEffect, useRef, useState, KeyboardEvent } from 'react';
import LetterEditor from '@/pages/hub/components/LetterEditor';
import { isEmail } from '@/lib/hrLetters';

export interface Person { id: string; full_name: string; email: string; role: string }

export interface LetterDraft {
  contractor_id: string;
  subject: string;
  body: string;
  cc: string[];
  bcc: string[];
  sender_name: string;
  signature_required: boolean;
  reply_by: string;
}

const DRAFT_KEY = 'huna-hr-letter-draft';

function readDraft(): Partial<LetterDraft> | null {
  try { const raw = localStorage.getItem(DRAFT_KEY); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function writeDraft(d: LetterDraft | null) {
  try { if (d) localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); else localStorage.removeItem(DRAFT_KEY); } catch { /* private mode */ }
}

/** YYYY-MM-DD in local time (toISOString would use UTC and be a day off in Manila mornings). */
const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Five calendar days out, the usual time given to reply in writing. */
function defaultReplyBy(): string {
  const d = new Date();
  d.setDate(d.getDate() + 5);
  return localDate(d);
}

/** A saved draft's reply-by date that has already passed goes back to the default. */
const freshReplyBy = (saved?: string) => (saved === '' ? '' : saved && saved >= localDate(new Date()) ? saved : defaultReplyBy());

// Chips for CC / BCC: pick a teammate or type any address; Enter, comma or Tab adds it.
// Pasting several addresses adds them all; anything that isn't an address stays in
// the box, marked red, and blocks sending (onPending) so nothing is silently dropped.
function RecipientField({ label, hint, value, onChange, people, onPending }: {
  label: string; hint: string; value: string[]; onChange: (v: string[]) => void; people: Person[];
  onPending: (hasUnadded: boolean) => void;
}) {
  const [text, setTextState] = useState('');
  const [open, setOpen] = useState(false);
  const setText = (t: string) => { setTextState(t); onPending(!!t.trim()); };
  const invalid = !!text.trim() && !isEmail(text.replace(/[,;]$/, ''));
  // Adds every valid address in `raw`; returns what couldn't be added.
  const addAll = (raw: string): string => {
    const parts = raw.split(/[\s,;]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
    const good = parts.filter(isEmail);
    const bad = parts.filter(x => !isEmail(x));
    const next = [...value];
    for (const g of good) if (!next.includes(g)) next.push(g);
    if (next.length !== value.length) onChange(next);
    return bad.join(', ');
  };
  const add = (raw: string) => setText(addAll(raw));
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (['Enter', ',', 'Tab', ';'].includes(e.key) && text.trim()) { e.preventDefault(); add(text); }
    if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
  };
  const q = text.trim().toLowerCase();
  const matches = people.filter(p => p.email && !value.includes(p.email.toLowerCase())
    && (!q || p.full_name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q))).slice(0, 6);
  const nameFor = (email: string) => people.find(p => p.email?.toLowerCase() === email)?.full_name;

  return (
    <div className="relative">
      <div className="flex items-start gap-3">
        <label className="w-12 pt-2 text-sm text-gray-400 flex-shrink-0">{label}</label>
        <div className={`flex-1 min-w-0 flex flex-wrap items-center gap-1.5 border rounded-lg px-2 py-1.5 ${invalid ? 'border-red-300 bg-red-50/40' : 'border-gray-200 focus-within:border-gray-400'}`}>
          {value.map(e => (
            <span key={e} className="inline-flex items-center gap-1 bg-gray-100 text-gray-700 text-xs rounded-md pl-2 pr-1 py-1">
              {nameFor(e) ? <><b className="font-medium">{nameFor(e)}</b><span className="text-gray-400">{e}</span></> : e}
              <button type="button" onClick={() => onChange(value.filter(x => x !== e))} className="w-4 h-4 flex items-center justify-center rounded hover:bg-gray-200 cursor-pointer" aria-label={`Remove ${e}`}>
                <i className="ri-close-line text-xs" />
              </button>
            </span>
          ))}
          <input
            value={text}
            onChange={e => { setText(e.target.value); setOpen(true); }}
            onKeyDown={onKey}
            onFocus={() => setOpen(true)}
            onBlur={() => { setTimeout(() => setOpen(false), 150); if (text.trim()) add(text); }}
            onPaste={e => { const t = e.clipboardData.getData('text'); if (/[\s,;]/.test(t.trim())) { e.preventDefault(); add(`${text} ${t}`); } }}
            aria-invalid={invalid}
            placeholder={value.length ? '' : hint}
            className="flex-1 min-w-[140px] text-sm py-1 outline-none bg-transparent"
          />
        </div>
      </div>
      {open && matches.length > 0 && (
        <div className="absolute left-[60px] right-0 top-full mt-1 z-20 bg-white border border-gray-100 rounded-lg shadow-lg py-1 max-h-56 overflow-auto">
          {matches.map(p => (
            <button key={p.id} type="button" onMouseDown={e => { e.preventDefault(); add(p.email); }}
              className="w-full text-left px-3 py-2 text-sm hover:bg-gray-50 cursor-pointer flex items-center justify-between gap-3">
              <span className="text-gray-900">{p.full_name}</span>
              <span className="text-xs text-gray-400 truncate">{p.email}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function LetterComposer({ people, senderName, onClose, onSend }: {
  people: Person[];
  senderName: string;
  onClose: () => void;
  onSend: (d: LetterDraft) => Promise<string | null>;
}) {
  const saved = useRef(readDraft()).current;
  // Only save a draft once something was actually written or chosen.
  const touched = useRef(false);
  const [pending, setPending] = useState<{ cc: boolean; bcc: boolean }>({ cc: false, bcc: false });
  const [d, setD] = useState<LetterDraft>({
    contractor_id: saved?.contractor_id ?? '',
    subject: saved?.subject ?? '',
    body: saved?.body ?? '',
    cc: saved?.cc ?? [],
    bcc: saved?.bcc ?? [],
    sender_name: saved?.sender_name || senderName,
    signature_required: saved?.signature_required ?? true,
    reply_by: freshReplyBy(saved?.reply_by),
  });
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (touched.current) writeDraft(d); }, [d]);

  const recipient = people.find(p => p.id === d.contractor_id);
  const unadded = pending.cc || pending.bcc;
  const ready = !!recipient && d.subject.trim() && d.body.trim() && d.sender_name.trim() && !unadded;
  const set = <K extends keyof LetterDraft>(k: K, v: LetterDraft[K]) => { touched.current = true; setD(prev => ({ ...prev, [k]: v })); };

  const send = async () => {
    setSending(true);
    setError('');
    const err = await onSend(d);
    setSending(false);
    if (err) { setError(err); setConfirming(false); return; }
    writeDraft(null);
  };

  const discard = () => {
    if (d.body.trim() && !window.confirm('Discard this draft?')) return;
    writeDraft(null);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-stretch sm:items-center justify-center sm:p-6" onClick={onClose}>
      <div className="bg-white w-full sm:max-w-3xl sm:rounded-2xl shadow-xl flex flex-col max-h-full sm:max-h-[92vh]" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
          <h2 className="font-semibold text-gray-900">New letter</h2>
          <button onClick={onClose} className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 cursor-pointer" aria-label="Close"><i className="ri-close-line text-lg" /></button>
        </div>

        <div className="flex-1 overflow-y-auto">
          <div className="px-5 py-4 space-y-3 border-b border-gray-100">
            <div className="flex items-center gap-3">
              <label className="w-12 text-sm text-gray-400 flex-shrink-0">To</label>
              <select value={d.contractor_id} onChange={e => set('contractor_id', e.target.value)}
                className="flex-1 min-w-0 border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white cursor-pointer">
                <option value="">Choose a team member…</option>
                {people.filter(p => p.role !== 'owner').map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}
              </select>
            </div>
            <RecipientField label="CC" hint="Shown on the letter. Gets a copy, and the reply." value={d.cc} onChange={v => set('cc', v)} people={people} onPending={x => setPending(p => ({ ...p, cc: x }))} />
            <RecipientField label="BCC" hint={`Gets a copy. ${recipient ? recipient.full_name.split(' ')[0] : 'They'} won't see it.`} value={d.bcc} onChange={v => set('bcc', v)} people={people} onPending={x => setPending(p => ({ ...p, bcc: x }))} />
            <div className="flex items-center gap-3">
              <label className="w-12 text-sm text-gray-400 flex-shrink-0">From</label>
              <input value={d.sender_name} onChange={e => set('sender_name', e.target.value)} className="flex-1 min-w-0 border border-gray-200 rounded-lg px-3 py-2 text-sm" />
            </div>
            <input value={d.subject} onChange={e => set('subject', e.target.value)} placeholder="Subject"
              className="w-full border-0 border-b border-gray-100 px-0 py-2 text-lg font-semibold text-gray-900 placeholder:text-gray-300 focus:ring-0 focus:outline-none" />
          </div>

          <div className="px-5 py-5">
            <LetterEditor value={d.body} onChange={v => set('body', v)} minHeight={380}
              placeholder="Write or paste the letter. Bold, headings and lists are kept." />
          </div>
        </div>

        <div className="border-t border-gray-100 px-5 py-4 space-y-3">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            <label className="flex items-center gap-2 cursor-pointer text-gray-700">
              <input type="checkbox" checked={d.signature_required} onChange={e => set('signature_required', e.target.checked)} className="accent-[#FF6B35]" />
              Ask them to sign it
            </label>
            <label className="flex items-center gap-2 text-gray-700">
              Reply by
              <input type="date" value={d.reply_by} onChange={e => set('reply_by', e.target.value)} className="border border-gray-200 rounded-lg px-2 py-1 text-sm" />
              {d.reply_by && <button type="button" onClick={() => set('reply_by', '')} className="text-xs text-gray-400 hover:text-gray-600 cursor-pointer">No deadline</button>}
            </label>
          </div>
          {unadded && <p className="text-sm text-red-600">There's an address in CC or BCC that wasn't added. Press Enter to add it, or fix or clear it.</p>}
          {error && <p className="text-sm text-red-600">{error}</p>}
          {confirming ? (
            <div className="flex flex-wrap items-center justify-between gap-3 bg-amber-50 rounded-xl px-4 py-3">
              <p className="text-sm text-amber-900">
                Send to <b>{recipient?.full_name}</b>{d.cc.length ? `, CC ${d.cc.length}` : ''}{d.bcc.length ? `, BCC ${d.bcc.length}` : ''}? They get it by email and in Sentro. It can't be edited after.
              </p>
              <div className="flex gap-2">
                <button onClick={() => setConfirming(false)} className="px-3 py-2 text-sm text-gray-600 hover:bg-white rounded-lg cursor-pointer">Back</button>
                <button onClick={send} disabled={sending} className="px-4 py-2 text-sm font-medium bg-[#FF6B35] text-white rounded-lg hover:bg-[#e55a24] disabled:opacity-50 cursor-pointer">
                  {sending ? 'Sending…' : 'Send letter'}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <button onClick={discard} className="text-sm text-gray-400 hover:text-gray-600 cursor-pointer">Discard draft</button>
              <button onClick={() => setConfirming(true)} disabled={!ready}
                className="flex items-center gap-2 px-4 py-2 text-sm font-medium bg-[#FF6B35] text-white rounded-lg hover:bg-[#e55a24] disabled:opacity-40 disabled:cursor-default cursor-pointer">
                <i className="ri-send-plane-line" /> Review and send
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
