const TRACKING_PARAMS: Record<string, true> = {
  gclid: true,
  fbclid: true,
  msclkid: true,
  _ga: true,
  mc_cid: true,
  mc_eid: true,
  yclid: true,
};

export function stripTrackingUrl(url: string): string {
  const parsed = new URL(url);
  for (const key of Array.from(parsed.searchParams.keys())) {
    const normalized = key.toLowerCase();
    if (normalized.startsWith("utm_") || TRACKING_PARAMS[normalized] === true) {
      parsed.searchParams.delete(key);
    }
  }
  return parsed.toString();
}
