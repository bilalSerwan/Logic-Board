import { cardStore } from './cardStore';

/** Optimistic toggle; rolls back when the PUT fails. */
export async function toggleAutoRenew(cardId: string, enabled: boolean) {
  const previous = cardStore.autoRenew;
  cardStore.autoRenew = enabled;
  const res = await fetch(`/cards/${cardId}/auto-renew`, {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });
  if (!res.ok) cardStore.autoRenew = previous;
}
