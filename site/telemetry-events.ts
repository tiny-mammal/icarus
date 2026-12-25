/**
 * What the public site counts (site/telemetry.ts sends, site/telemetry-worker.ts
 * writes). The diary app at `/app/` sends nothing.
 */
export const TELEMETRY_EVENTS = [
  'visit', 'returned', 'engaged', 'session', 'leave',
  // The download page was opened.
  'download_opened',
  // A build was downloaded; `detail` is its asset id.
  'download',
  // A link to the web app was followed.
  'app_opened',
] as const;

export type TelemetryEvent = (typeof TELEMETRY_EVENTS)[number];
