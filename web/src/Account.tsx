import { useState, type FormEvent } from 'react';
import { api, CITIES, type Diet, type User } from './api.js';
import { Dialog, DietFields } from './parts.js';

export function Welcome({ onUser }: { onUser: (user: User) => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function enter(path: string, body: unknown) {
    setBusy(true); setError('');
    try { onUser((await api<{ user: User }>(path, 'POST', body)).user); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    void enter(`/auth/${mode}`, mode === 'login' ? { email: f.email, password: f.password }
      : { email: f.email, password: f.password, name: f.name, city: f.city, address: f.address, budget: Number(f.budget), diet, allergens });
  }
  return (
    <main className="welcome">
      <section className="pitch">
        <p className="wordmark">Twiggy</p>
        <h1>Say what you feel like eating.</h1>
        <div className="sample" aria-label="Example conversation">
          <p className="bubble me">Something spicy under ₹300, here in 30 minutes. No peanuts, I'm vegetarian.</p>
          <p className="bubble genie">Mysore Masala Dosa fits. ₹272, about 27 minutes. Shall I place it?</p>
        </div>
        <p>Genie knows your diet and allergies, and never orders until you say yes.</p>
      </section>
      <section className="door">
        <h2>{mode === 'login' ? 'Log in' : 'Create your account'}</h2>
        <form onSubmit={submit}>
          {mode === 'signup' && <label>Name<input name="name" autoComplete="given-name" required maxLength={60} /></label>}
          <label>Email<input name="email" type="email" autoComplete="email" required /></label>
          <label>Password<input name="password" type="password" minLength={mode === 'signup' ? 8 : 1} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required /></label>
          {mode === 'signup' && <>
            <div className="pair">
              <label>City<select name="city">{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
              <label>Usual budget (₹)<input name="budget" type="number" min={50} defaultValue={500} required /></label>
            </div>
            <label>Delivery address<input name="address" autoComplete="street-address" required maxLength={200} /></label>
            <DietFields diet={diet} allergens={allergens} onDiet={setDiet} onAllergens={setAllergens} />
          </>}
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={busy}>{mode === 'login' ? 'Log in' : 'Create account'}</button>
        </form>
        <button className="quiet" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setError(''); }}>{mode === 'login' ? 'Create an account' : 'I already have an account'}</button>
        <div className="demo"><span>Just looking? Use a demo account:</span>
          <button disabled={busy} onClick={() => enter('/auth/login', { email: 'veg@twiggy.demo', password: 'genie-demo-2026' })}>Vegetarian in Bengaluru</button>
          <button disabled={busy} onClick={() => enter('/auth/login', { email: 'nonveg@twiggy.demo', password: 'genie-demo-2026' })}>Eats everything, in Mumbai</button>
        </div>
      </section>
    </main>
  );
}

export function ProfileDialog({ user, onSaved, onClose, onLogout }: { user: User; onSaved: (u: User) => void; onClose: () => void; onLogout: () => void }) {
  const [diet, setDiet] = useState(user.diet);
  const [allergens, setAllergens] = useState(user.allergens);
  const [pin, setPin] = useState<{ lat: number; lng: number }>();
  const [message, setMessage] = useState('');
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try { onSaved((await api<{ user: User }>('/me', 'PATCH', { name: f.name, city: f.city, address: f.address, budget: Number(f.budget), diet, allergens, ...pin })).user); onClose(); }
    catch (err) { setMessage((err as Error).message); }
  }
  const locate = () => navigator.geolocation?.getCurrentPosition(
    (p) => { setPin({ lat: p.coords.latitude, lng: p.coords.longitude }); setMessage('Location added. Save to use it for delivery times.'); },
    () => setMessage('Couldn\'t get your location. Delivery times will use the city centre.'));
  return (
    <Dialog title="Your profile" onClose={onClose}>
      <form onSubmit={submit}>
        <label>Name<input name="name" defaultValue={user.name} required maxLength={60} /></label>
        <div className="pair">
          <label>City<select name="city" defaultValue={user.city}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
          <label>Usual budget (₹)<input name="budget" type="number" min={50} defaultValue={user.budget} required /></label>
        </div>
        <label>Delivery address<input name="address" defaultValue={user.address} required maxLength={200} /></label>
        <button type="button" className="quiet" onClick={locate}>Use my location for delivery times</button>
        <DietFields diet={diet} allergens={allergens} onDiet={setDiet} onAllergens={setAllergens} />
        {message && <p className="note" role="status">{message}</p>}
        <div className="row"><button className="primary">Save profile</button><button type="button" className="quiet" onClick={onLogout}>Log out</button></div>
      </form>
    </Dialog>
  );
}

export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const config = JSON.stringify({ mcpServers: { twiggy: { url: `${location.origin}/mcp`, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);
  const make = () => api<{ token: string }>('/me/mcp-token', 'POST').then((r) => setToken(r.token), (e) => setError(e.message));
  return (
    <Dialog title="Order from another assistant" onClose={onClose}>
      <p>Cursor, MCP Inspector and other MCP apps can order from Twiggy as you. Your diet and allergy rules still apply there.</p>
      {!token ? <button className="primary" onClick={make}>Create access token</button> : <>
        <p>Paste this into your assistant's MCP settings. Anyone with this token can order as you, so keep it private. You won't see it again.</p>
        <pre tabIndex={0}>{config}</pre>
        <button className="primary" onClick={() => navigator.clipboard.writeText(config)}>Copy settings</button>
      </>}
      {error && <p className="error" role="alert">{error}</p>}
    </Dialog>
  );
}
