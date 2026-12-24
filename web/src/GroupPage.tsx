import { useEffect, useState } from 'react';
import { api, label, type Diet, type Group } from './api.js';
import { DietFields, Lines, VegMark } from './parts.js';

export function GroupPage({ code }: { code: string }) {
  const [group, setGroup] = useState<Group>();
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [diet, setDiet] = useState<Diet>('nonveg');
  const [allergens, setAllergens] = useState<string[]>([]);
  useEffect(() => {
    const load = () => api<Group>(`/group/${code}`).then(setGroup, (e) => { setGroup(undefined); setError(e.message); });
    void load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [code]);
  if (!group) return <main className="group"><p className="wordmark">Twiggy</p><p role="status">{error || 'Opening the group order…'}</p></main>;

  const mine = (id: string) => group.cart.items.find((i) => i.dish_id === id && i.added_by === name.trim())?.quantity ?? 0;
  async function set(dish_id: string, quantity: number) {
    setError('');
    if (!name.trim()) { setError('Enter your name first, so everyone knows whose dish is whose.'); document.getElementById('guest')?.focus(); return; }
    try { setGroup(await api<Group>(`/group/${code}/items`, 'POST', { name, diet, allergens, dish_id, quantity })); }
    catch (e) { setError((e as Error).message); }
  }
  return (
    <main className="group">
      <p className="wordmark">Twiggy</p>
      <h1>{group.host} is ordering from {group.restaurant.name}</h1>
      <p>Add what you'd like. {group.host} checks the cart and places the order.{group.cart.max_total ? ` The limit for the whole order is ₹${group.cart.max_total}.` : ''}</p>
      <div className="group-grid">
        <section>
          <label>Your name<input id="guest" value={name} maxLength={30} onChange={(e) => setName(e.target.value)} /></label>
          <DietFields diet={diet} allergens={allergens} onDiet={setDiet} onAllergens={setAllergens} />
          {error && <p className="error" role="alert">{error}</p>}
          <ul className="menu">
            {group.dishes.map((d) => (
              <li key={d.dish_id}>
                <span><VegMark type={d.veg_type} /> {d.name}{d.allergens.length > 0 && <small>Contains {d.allergens.map((a) => label(a).toLowerCase()).join(', ')}</small>}</span>
                <span className="money">₹{d.price}</span>
                {mine(d.dish_id) > 0
                  ? <span className="stepper"><button aria-label={`One less ${d.name}`} onClick={() => set(d.dish_id, mine(d.dish_id) - 1)}>−</button>{mine(d.dish_id)}<button aria-label={`One more ${d.name}`} onClick={() => set(d.dish_id, mine(d.dish_id) + 1)}>+</button></span>
                  : <button onClick={() => set(d.dish_id, 1)}>Add</button>}
              </li>
            ))}
          </ul>
        </section>
        <aside className="ticket"><h2>Everyone's order</h2><Lines items={group.cart.items} /><p className="total"><span>Total</span><span>₹{group.cart.total}</span></p></aside>
      </div>
    </main>
  );
}
