import { useEffect, useRef, type ReactNode } from 'react';
import { ALLERGENS, DIET_LABELS, label, type Cart, type Diet, type Order } from './api.js';

/** The square-and-dot mark printed on every packet of food sold in India. */
export function VegMark({ type }: { type: string }) {
  const name = type === 'veg' ? 'Vegetarian' : type === 'egg' ? 'Contains egg' : 'Non-vegetarian';
  return <span className={`mark mark-${type}`} role="img" aria-label={name} title={name} />;
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current.close()} aria-label={title}>
      <div className="dialog-body">
        <header><h2>{title}</h2><button className="quiet" onClick={() => ref.current!.close()}>Close</button></header>
        {children}
      </div>
    </dialog>
  );
}

export function DietFields({ diet, allergens, onDiet, onAllergens }: { diet: Diet; allergens: string[]; onDiet: (d: Diet) => void; onAllergens: (a: string[]) => void }) {
  return (
    <>
      <fieldset><legend>I eat</legend><div className="choices">
        {(Object.keys(DIET_LABELS) as Diet[]).map((d) => (
          <label key={d} className="choice"><input type="radio" name="diet" checked={diet === d} onChange={() => onDiet(d)} /><span>{DIET_LABELS[d]}</span></label>
        ))}
      </div></fieldset>
      <fieldset><legend>I'm allergic to</legend><div className="choices">
        {ALLERGENS.map((a) => (
          <label key={a} className="choice"><input type="checkbox" checked={allergens.includes(a)} onChange={(e) => onAllergens(e.target.checked ? [...allergens, a] : allergens.filter((x) => x !== a))} /><span>{label(a)}</span></label>
        ))}
      </div></fieldset>
    </>
  );
}

export function Lines({ items }: { items: Cart['items'] }) {
  return (
    <ul className="lines">
      {items.map((i) => (
        <li key={`${i.dish_id}${i.added_by}`}>
          <span className="qty">{i.quantity}</span>
          <span className="dish"><VegMark type={i.veg_type} /> {i.name}{i.added_by && <small> for {i.added_by}</small>}</span>
          <span className="money">₹{i.line_total}</span>
        </li>
      ))}
    </ul>
  );
}

const STAGES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const STAGE_TEXT: Record<string, string> = {
  PLACED: 'Sent to the restaurant', ACCEPTED: 'Restaurant accepted it', PREPARING: 'Being cooked', OUT_FOR_DELIVERY: 'On the way to you',
  DELIVERED: 'Delivered. Enjoy!', CANCELLED: 'Order cancelled',
};
export function Tracker({ order, onCancel }: { order: Order; onCancel?: () => void }) {
  const at = STAGES.indexOf(order.status);
  return (
    <section className={`tracker ${order.status === 'CANCELLED' ? 'is-cancelled' : ''}`} aria-live="polite">
      <div className="tracker-top"><strong>{STAGE_TEXT[order.status]}</strong><span>{order.restaurant.name}, ₹{order.total}</span></div>
      {order.status !== 'CANCELLED' && <div className="steps" role="img" aria-label={`Step ${at + 1} of ${STAGES.length}`}>{STAGES.map((s, i) => <i key={s} className={i <= at ? 'on' : ''} />)}</div>}
      <div className="tracker-foot"><span>{order.order_id}</span>{order.can_cancel && onCancel && <button className="quiet" onClick={onCancel}>Cancel order</button>}</div>
    </section>
  );
}
