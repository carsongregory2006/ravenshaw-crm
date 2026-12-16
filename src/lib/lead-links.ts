/** Website and Google links for a lead, from the company record or the lead list's extra columns. */

const WEB_KEYS = /^(website|web_site|url|site|domain)$/i;
const GOOGLE_KEYS = /^(google_listing|google_business_url|google_url|gmb|maps_url|google_maps)$/i;

const asHttp = (v: string | null | undefined) => {
  const t = v?.trim();
  if (!t || /\s/.test(t)) return null;
  if (/^https?:\/\//i.test(t)) return t;
  return /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?$/i.test(t) ? `https://${t}` : null;
};

export function leadLinks(lead: { website?: string | null; company?: string | null; name?: string | null; details?: Record<string, unknown> | null }) {
  const details = Object.entries(lead.details ?? {}).map(([k, v]) => [k, v == null ? "" : String(v)] as const);
  const website = asHttp(lead.website) ?? asHttp(details.find(([k]) => WEB_KEYS.test(k))?.[1]);
  const listing = asHttp(details.find(([k]) => GOOGLE_KEYS.test(k))?.[1]);
  const city = details.find(([k]) => /^city$/i.test(k))?.[1];
  const who = lead.company || (lead.name && lead.name !== "Unnamed" ? lead.name : null);
  const google = listing ?? (who ? `https://www.google.com/search?q=${encodeURIComponent([who, city].filter(Boolean).join(" "))}` : null);
  return { website, google, googleIsListing: !!listing };
}

/** "acme.com" from a URL, for display. */
export const shortUrl = (u: string) => u.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
