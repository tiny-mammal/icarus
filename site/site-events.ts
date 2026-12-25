/**
 * What the public site reports besides the visit itself (site/telemetry.ts):
 * the download page, the builds taken from it and the way to the web app.
 */
import { linkStep } from './promo';
import { startTelemetry, track } from './telemetry';

/** `/download/<asset id>`, whatever version it asks for. */
export const downloadedAsset = (pathname: string): string => pathname.split('/')[2] ?? '';

function onLink(event: MouseEvent): void {
  if (event.type === 'auxclick' && event.button !== 1) return;
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
  const step = link && linkStep(link, location.origin);
  if (step === 'download') track('download', { detail: downloadedAsset(link!.pathname) });
  else if (step === 'open-app') track('app_opened', { oncePerVisit: true });
}

/** Run on every page load of the public site. */
export function startSiteTelemetry(): void {
  startTelemetry();
  document.addEventListener('click', onLink, { capture: true });
  document.addEventListener('auxclick', onLink, { capture: true });
  if (/\/download\/?$/.test(location.pathname)) track('download_opened', { oncePerVisit: true });
}
