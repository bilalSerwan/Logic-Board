import type { HomeResponse } from '../../api/home';
import { cardStore } from '../cards/cardStore';

/** Header texts for the Home screen: title always, subtitle only while auto renew is on. */
export function useHomeHeader(home: HomeResponse) {
  const autoRenew = cardStore.autoRenew;
  return {
    title: home.homeTitle,
    subtitle: autoRenew ? (home.homeSubtitle ?? undefined) : undefined,
  };
}
