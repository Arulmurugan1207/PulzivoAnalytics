/**
 * The prerendered homepage paints the hero dashboard image before Angular
 * boots. Bootstrap wipes <app-root>, which would destroy that node and make
 * a newly created <img> the LCP after JS (several seconds on mid-range
 * phones). These helpers move the same element out of <app-root> and back
 * into the Angular hero so LCP can stay on the first paint.
 *
 * That homepage document is also the SPA fallback for /dashboard/*, /demo,
 * /share and the other extensionless app routes. Parking #lcp-hero-shot on
 * document.body there leaves the marketing demo card (position:absolute)
 * on top of the dashboard: only Home calls adoptLcpHero(), and those routes
 * never mount it. Park the node only for "/", the one route that always
 * mounts Home. /signup and /register use Home too, but a signed-in visitor
 * is redirected to the dashboard before adoption, which would strand the card.
 */
export const LCP_HERO_ID = 'lcp-hero-shot';
export const LCP_HOLDER_ID = 'lcp-hero-holder';

/** True only for the homepage, where Home is guaranteed to adopt the parked node. */
export function shouldPreserveLcpHero(pathname: string): boolean {
  const path = String(pathname ?? '').split('?')[0].split('#')[0];
  const trimmed = path.replace(/\/+$/, '') || '/';
  return trimmed === '/';
}

export function preserveLcpHero(pathname?: string): void {
  if (typeof document === 'undefined') return;
  const path = pathname ?? (typeof location !== 'undefined' ? location.pathname : '/');
  if (!shouldPreserveLcpHero(path)) return;
  const shot = document.getElementById(LCP_HERO_ID);
  if (!shot || document.getElementById(LCP_HOLDER_ID)) return;
  const rect = shot.getBoundingClientRect();
  const holder = document.createElement('div');
  holder.id = LCP_HOLDER_ID;
  holder.style.cssText = [
    'position:absolute',
    `left:${Math.round(rect.left + window.scrollX)}px`,
    `top:${Math.round(rect.top + window.scrollY)}px`,
    `width:${Math.round(rect.width)}px`,
    'margin:0',
    'z-index:3',
    'pointer-events:none',
  ].join(';');
  holder.appendChild(shot);
  document.body.appendChild(holder);
}

export function adoptLcpHero(host: Element | null | undefined): boolean {
  if (!host || typeof document === 'undefined') return false;
  const shot = document.getElementById(LCP_HERO_ID);
  if (!shot) return false;
  if (shot.parentElement !== host) host.appendChild(shot);
  document.getElementById(LCP_HOLDER_ID)?.remove();
  return true;
}

export function prerenderedLcpHeroExists(): boolean {
  return typeof document !== 'undefined' && !!document.getElementById(LCP_HERO_ID);
}
