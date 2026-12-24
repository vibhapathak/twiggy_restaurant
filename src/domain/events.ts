import { EventEmitter } from 'node:events';

/** In-process pub/sub. Channel = user id; the SSE route forwards each event to that user's browser. */
const bus = new EventEmitter().setMaxListeners(0);

export type UserEvent = { type: 'order' | 'cart'; data: unknown };
export const publish = (userId: string, event: UserEvent) => void bus.emit(userId, event);
export function subscribe(userId: string, listener: (event: UserEvent) => void) {
  bus.on(userId, listener);
  return () => void bus.off(userId, listener);
}
