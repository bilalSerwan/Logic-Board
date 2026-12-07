// GET /home — the home screen payload (card "GET /home" on the Visa board).
export interface Card {
  id: string;
  autoRenew: boolean;
  expiresAt: string;
}

export interface HomeResponse {
  homeTitle: string;
  homeSubtitle?: string | null;
  cards: Card[];
}

export async function getHome(): Promise<HomeResponse> {
  const res = await fetch('/home');
  return (await res.json()) as HomeResponse;
}
