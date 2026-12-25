/** Never put an invitation in route parameters, persisted navigation state, or logs. */
export const isNearbyLink = (url: string) =>
  /^(?:pulsecam|pulsenearby):\/\/nearby(?:[/?#]|$)/i.test(url);

let incoming: { id: number; code: string } | null = null;
let nextId = 0;
const listeners = new Set<() => void>();

export function receiveNearbyLink(code: string) {
  if (incoming?.code === code) return;
  incoming = { id: ++nextId, code };
  listeners.forEach((notify) => notify());
}

export const getNearbyLink = () => incoming;

export function subscribeNearbyLink(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function clearNearbyLink(link: ReturnType<typeof getNearbyLink>) {
  if (incoming !== link) return;
  incoming = null;
  listeners.forEach((notify) => notify());
}
