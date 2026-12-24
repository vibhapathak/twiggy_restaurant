import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, label, streamChat, type Cart, type Order, type Suggestions, type User } from './api.js';
import { Lines, Tracker } from './parts.js';
import { canListen, speak, useListening, type VoiceLang } from './voice.js';

interface Step { id: string; name: string; ok?: boolean; summary?: string }
type Entry =
  | { kind: 'user'; text: string }
  | { kind: 'genie'; text: string; steps: Step[]; preview?: { cart: Cart; address: string; second: boolean }; error?: string; live?: boolean }
  | { kind: 'order'; id: string };

const TOOL_TEXT: Record<string, string> = {
  search_restaurants: 'Searched restaurants', get_menu: 'Read the menu', add_to_cart: 'Changed the cart', view_cart: 'Checked the cart',
  preview_order: 'Previewed the order', place_order: 'Placed the order', track_order: 'Checked the order', cancel_order: 'Cancelled the order',
};

/** **bold** and "- " bullets are all Genie ever sends. */
function Rich({ text }: { text: string }) {
  return <>{text.trim().split('\n').filter((l) => l.trim()).map((line, i) => (
    <p key={i} className={/^\s*[-*•] /.test(line) ? 'bullet' : ''}>
      {line.replace(/^\s*[-*•] /, '').split(/\*\*(.+?)\*\*/).map((s, j) => (j % 2 ? <strong key={j}>{s}</strong> : s))}
    </p>
  ))}</>;
}

function Trace({ steps, live }: { steps: Step[]; live?: boolean }) {
  if (!steps.length) return null;
  const refused = steps.filter((s) => s.ok === false).length;
  return (
    <details className="trace" open={live}>
      <summary>{live ? 'Working on it' : `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}${refused ? `, ${refused} refused by Twiggy` : ''}`}</summary>
      <ol>{steps.map((s) => (
        <li key={s.id} className={s.ok === undefined ? 'running' : s.ok ? 'ok' : 'refused'}>
          <span>{s.ok === false ? label(s.name) : TOOL_TEXT[s.name] ?? s.name}</span><span>{s.summary ?? 'Running'}</span>
        </li>
      ))}</ol>
    </details>
  );
}

export function Chat({ user, orders, hints, onTurnEnd, onOrder }: { user: User; orders: Record<string, Order>; hints?: Suggestions; onTurnEnd: () => void; onOrder: (o: Order) => void }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [aloud, setAloud] = useState(false);
  const [lang, setLang] = useState<VoiceLang>('en-IN');
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api<{ messages: { role: string; text: string }[] }>('/chat').then(({ messages }) =>
      setEntries(messages.map((m) => (m.role === 'user' ? { kind: 'user', text: m.text } : { kind: 'genie', text: m.text, steps: [] }))), () => {});
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [entries]);

  const edit = (change: (g: Extract<Entry, { kind: 'genie' }>) => void) => setEntries((all) => {
    const at = all.findLastIndex((e) => e.kind === 'genie');
    const copy = structuredClone(all[at]) as Extract<Entry, { kind: 'genie' }>;
    change(copy);
    return all.map((e, i) => (i === at ? copy : e));
  });

  async function send(text: string, viaVoice = false) {
    if (!text.trim() || busy) return;
    setBusy(true); setDraft(''); setNotice('');
    // Old previews can no longer be confirmed, so their buttons go away.
    setEntries((all) => [...all.map((e) => (e.kind === 'genie' ? { ...e, preview: undefined } : e)), { kind: 'user', text }, { kind: 'genie', text: '', steps: [], live: true }]);
    let reply = '';
    const placed: Order[] = [];
    try {
      await streamChat(text, (e) => {
        if (e.type === 'text') { reply += e.delta; edit((g) => { g.text += e.delta; }); }
        if (e.type === 'tool_call') edit((g) => { g.steps.push({ id: e.id, name: e.name }); });
        if (e.type === 'tool_result') edit((g) => { Object.assign(g.steps.find((s) => s.id === e.id)!, { ok: e.ok, summary: e.summary }); if (e.name === 'add_to_cart' && e.ok) g.preview = undefined; });
        if (e.type === 'preview') edit((g) => { g.preview = { cart: e.preview.cart, address: e.preview.delivery_address, second: e.second }; });
        if (e.type === 'order') { onOrder(e.order); placed.push(e.order); }
        if (e.type === 'error') edit((g) => { g.error = e.message; });
      });
    } catch (error) { edit((g) => { g.error = (error as Error).message; }); }
    edit((g) => { g.live = false; });
    if (placed.length) setEntries((all) => [...all.filter((e) => !(e.kind === 'order' && placed.some((o) => o.order_id === e.id))), { kind: 'order', id: placed.at(-1)!.order_id }]);
    if (aloud || viaVoice) speak(reply, lang);
    setBusy(false);
    onTurnEnd();
  }
  const voice = useListening(lang, setDraft, (text) => void send(text, true), setNotice);

  async function restart() { await api('/chat/new', 'POST').catch(() => {}); setEntries([]); setNotice(''); }
  const cancel = (id: string) => api<Order>(`/orders/${id}/cancel`, 'POST').then(onOrder, (e) => setNotice(e.message));

  return (
    <section className="chat" aria-label="Chat with Genie">
      <div className="log">
        {!entries.length && (
          <div className="empty">
            <h1>Hi {user.name}. What are we eating?</h1>
            <p>Tell Genie a dish, a mood, a budget or a deadline. English, Hindi and Hinglish all work.</p>
            {hints && <div className="hints">
              {hints.usuals.slice(0, 1).map((u) => <button key={u.dish} onClick={() => send(`Get me my usual ${u.dish} from ${u.restaurant}`)}>Your usual {u.dish} from {u.restaurant}</button>)}
              {hints.picks.map((p) => <button key={p.dish_id} onClick={() => send(`Order ${p.dish} from ${p.restaurant}`)}>{hints.slot}: {p.dish} from {p.restaurant}, ₹{p.price}</button>)}
              <button onClick={() => send('Kuch teekha khana hai, ₹300 ke andar, 40 minute mein')}>Kuch teekha, ₹300 ke andar</button>
            </div>}
          </div>
        )}
        {entries.map((e, i) => {
          if (e.kind === 'user') return <div key={i} className="bubble me">{e.text}</div>;
          if (e.kind === 'order') return orders[e.id] && <Tracker key={i} order={orders[e.id]!} onCancel={() => cancel(e.id)} />;
          return (
            <div key={i} className="turn">
              <Trace steps={e.steps} live={e.live} />
              {e.live && !e.text && !e.steps.length && <p className="thinking" role="status">Genie is thinking</p>}
              {e.text && <div className="bubble genie"><Rich text={e.text} /></div>}
              {e.preview && !e.live && (
                <div className="ticket preview">
                  <h2>{e.preview.second ? 'Large order. Confirm once more' : `Order from ${e.preview.cart.restaurant?.name}`}</h2>
                  <Lines items={e.preview.cart.items} />
                  <p className="total"><span>Total</span><span>₹{e.preview.cart.total}</span></p>
                  <p>About {e.preview.cart.eta_minutes} minutes to {e.preview.address}</p>
                  <div className="row"><button className="primary" disabled={busy} onClick={() => send('Yes, place the order')}>{e.preview.second ? `Yes, spend ₹${e.preview.cart.total}` : 'Place order'}</button>
                    <button disabled={busy} onClick={() => { setDraft('Change '); document.getElementById('say')?.focus(); }}>Change something</button></div>
                </div>
              )}
              {e.error && <p className="error" role="alert">{e.error}</p>}
            </div>
          );
        })}
        <div ref={end} />
      </div>
      {notice && <p className="error notice" role="alert">{notice}</p>}
      <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); void send(draft); }}>
        <div className="say">
          <input id="say" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={voice.listening ? 'Listening' : 'Tell Genie what you want'} aria-label="Message to Genie" autoComplete="off" maxLength={1000} />
          {canListen && <button type="button" className={voice.listening ? 'mic on' : 'mic'} aria-pressed={voice.listening} aria-label={voice.listening ? 'Stop listening' : 'Speak your order'} disabled={busy} onClick={voice.toggle}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
          </button>}
          <button className="primary" disabled={busy || !draft.trim()}>Send</button>
        </div>
        <div className="options">
          <label><input type="checkbox" checked={aloud} onChange={(e) => { setAloud(e.target.checked); if (!e.target.checked) window.speechSynthesis?.cancel(); }} /> Read replies aloud</label>
          {canListen && <label>Voice <select value={lang} onChange={(e) => setLang(e.target.value as VoiceLang)}><option value="en-IN">English / Hinglish</option><option value="hi-IN">Hindi</option></select></label>}
          <button type="button" className="quiet" disabled={busy || !entries.length} onClick={restart}>New chat</button>
        </div>
      </form>
    </section>
  );
}
