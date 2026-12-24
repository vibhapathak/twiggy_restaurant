import '@fontsource/baloo-2/600.css';
import '@fontsource/baloo-2/700.css';
import '@fontsource/mukta/400.css';
import '@fontsource/mukta/600.css';
import './style.css';
import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConnectDialog, ProfileDialog, Welcome } from './Account.js';
import { api, type Cart, type Order, type Suggestions, type User } from './api.js';
import { Chat } from './Chat.js';
import { GroupPage } from './GroupPage.js';
import { Lines, Tracker } from './parts.js';

function CartTicket({ cart, orders, onOrder }: { cart?: Cart; orders: Order[]; onOrder: (o: Order) => void }) {
  const [link, setLink] = useState('');
  const [message, setMessage] = useState('');
  const count = cart?.items.reduce((n, i) => n + i.quantity, 0) ?? 0;
  useEffect(() => { if (!count) setLink(''); }, [count]);
  const act = (work: Promise<unknown>) => { setMessage(''); work.catch((e) => setMessage(e.message)); };
  const change = (dish_id: string, quantity: number) => act(api('/cart/items', 'POST', { dish_id, quantity, mode: 'set' }));
  const share = () => act(api<{ code: string }>('/cart/share', 'POST').then(({ code }) => {
    const url = `${location.origin}/g/${code}`; setLink(url); return navigator.clipboard?.writeText(url).then(() => setMessage('Link copied. Send it to your friends.'), () => {});
  }));
  const active = orders.filter((o) => !['DELIVERED', 'CANCELLED'].includes(o.status));
  return (
    <aside className="side" aria-label="Cart and orders">
      {active.map((o) => <Tracker key={o.order_id} order={o} onCancel={() => act(api<Order>(`/orders/${o.order_id}/cancel`, 'POST').then(onOrder))} />)}
      <details className="ticket cart" open={window.innerWidth > 860 || undefined}>
        <summary><h2>{cart?.restaurant ? cart.restaurant.name : 'Your cart'}</h2><span>{count ? `${count} ${count === 1 ? 'item' : 'items'}, ₹${cart!.total}` : 'Empty'}</span></summary>
        {!count ? <p>Dishes land here as Genie adds them.</p> : <>
          <Lines items={cart!.items} />
          <p className="total"><span>Total</span><span>₹{cart!.total}</span></p>
          <p>About {cart!.eta_minutes} minutes{cart!.max_total ? `. Limit for this order: ₹${cart!.max_total}` : ''}</p>
          <div className="edit">{cart!.items.filter((i) => !i.added_by).map((i) => (
            <span key={i.dish_id} className="stepper"><button aria-label={`One less ${i.name}`} onClick={() => change(i.dish_id, i.quantity - 1)}>−</button><span>{i.name}</span><button aria-label={`One more ${i.name}`} onClick={() => change(i.dish_id, i.quantity + 1)}>+</button></span>
          ))}{cart!.items.filter((i) => i.added_by).map((i) => (
            <button key={i.dish_id + i.added_by} className="quiet" onClick={() => change(i.dish_id, 0)}>Remove {i.name} for {i.added_by}</button>
          ))}</div>
          <div className="row"><button onClick={share}>Order with friends</button><button className="quiet" onClick={() => act(api('/cart', 'DELETE'))}>Empty cart</button></div>
          {link && <input className="link" readOnly value={link} aria-label="Group order link" onFocus={(e) => e.target.select()} />}
        </>}
        {message && <p className="note" role="status">{message}</p>}
      </details>
    </aside>
  );
}

function App() {
  const [user, setUser] = useState<User | null>();
  const [cart, setCart] = useState<Cart>();
  const [orders, setOrders] = useState<Record<string, Order>>({});
  const [hints, setHints] = useState<Suggestions>();
  const [dialog, setDialog] = useState<'profile' | 'connect'>();
  const addOrder = useCallback((o: Order) => setOrders((all) => ({ ...all, [o.order_id]: o })), []);
  const refresh = useCallback(() => {
    api<Cart>('/cart').then(setCart, () => {});
    api<Suggestions>('/suggestions').then(setHints, () => {});
  }, []);

  useEffect(() => { api<{ user: User }>('/me').then((r) => setUser(r.user), () => setUser(null)); }, []);
  const signedIn = Boolean(user);
  useEffect(() => {
    if (!signedIn) return;
    refresh();
    const loadOrders = () => api<{ orders: Order[] }>('/orders').then((r) => setOrders(Object.fromEntries(r.orders.map((o) => [o.order_id, o]))), () => {});
    const events = new EventSource('/api/events');
    events.onopen = loadOrders; // also after a reconnect, so no update is missed
    events.onmessage = (e) => { const event = JSON.parse(e.data); if (event.type === 'cart') setCart(event.data); if (event.type === 'order') addOrder(event.data); };
    return () => events.close();
  }, [signedIn, refresh, addOrder]);

  if (user === undefined) return <p className="loading" role="status">Opening Twiggy</p>;
  if (!user) return <Welcome onUser={setUser} />;
  const logout = () => api('/auth/logout', 'POST').finally(() => location.reload());
  return (
    <div className="app">
      <header className="bar"><p className="wordmark">Twiggy</p>
        <nav><button className="quiet" onClick={() => setDialog('connect')}>Connect assistant</button><button className="quiet" onClick={() => setDialog('profile')}>{user.name}, {user.city}</button></nav></header>
      <main className="table">
        <Chat user={user} orders={orders} hints={hints} onTurnEnd={refresh} onOrder={addOrder} />
        <CartTicket cart={cart} orders={Object.values(orders)} onOrder={addOrder} />
      </main>
      {dialog === 'profile' && <ProfileDialog user={user} onSaved={(u) => { setUser(u); refresh(); }} onClose={() => setDialog(undefined)} onLogout={logout} />}
      {dialog === 'connect' && <ConnectDialog onClose={() => setDialog(undefined)} />}
    </div>
  );
}

const group = location.pathname.match(/^\/g\/([\w-]+)$/)?.[1];
createRoot(document.getElementById('root')!).render(group ? <GroupPage code={group} /> : <App />);
