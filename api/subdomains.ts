import type { VercelRequest, VercelResponse } from "@vercel/node";
import { cacheGet, cacheSet } from "../lib/cache";
import { checkWildcardDns, normalizeDomain } from "../lib/net";
import { discoverSubdomains, Discovered, SourceReport } from "../lib/sources";
import { clientIp, rateLimit } from "../lib/ratelimit";
import { DomainExpiry, lookupDomainExpiry } from "../lib/whois";

export const config = { maxDuration: 60 };

const CACHE_TTL_MS = 10 * 60_000;
// The registration's renewal date barely ever changes, so it's worth caching far longer
// than the subdomain list, independently of it.
const WHOIS_CACHE_TTL_MS = 24 * 60 * 60_000;

type CachedResult = {
  hosts: Discovered[];
  reports: SourceReport[];
  wildcard: { detected: boolean; ips: string[] };
};

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const limited = rateLimit(`subdomains:${clientIp(req)}`, 10, 60_000);
  if (!limited.ok) {
    res.setHeader("retry-after", String(limited.retryAfter));
    return res.status(429).json({ error: "Too many requests. Try again shortly." });
  }

  const raw = typeof req.query.domain === "string" ? req.query.domain : "";
  const domain = normalizeDomain(raw);
  if (!domain) {
    return res.status(400).json({ error: "Enter a valid domain, for example example.com." });
  }

  const started = Date.now();
  const cacheKey = `subdomains:${domain}`;
  let cached = true;
  let result = cacheGet<CachedResult>(cacheKey);

  if (!result) {
    cached = false;
    const [discovery, wildcard] = await Promise.all([discoverSubdomains(domain), checkWildcardDns(domain)]);
    result = { hosts: discovery.hosts, reports: discovery.reports, wildcard };

    const hasAnyData = result.hosts.length > 0 || result.reports.some((r) => r.ok);
    if (hasAnyData) cacheSet(cacheKey, result, CACHE_TTL_MS);
  }

  const { hosts, reports, wildcard } = result;

  if (hosts.length === 0 && reports.every((r) => !r.ok)) {
    return res.status(502).json({
      error: "None of the data sources responded. Check your connection and try again.",
      sources: reports,
    });
  }

  const whoisCacheKey = `whois:${domain}`;
  let registration = cacheGet<DomainExpiry>(whoisCacheKey);
  if (!registration) {
    registration = await lookupDomainExpiry(domain);
    if (registration.expiresAt) cacheSet(whoisCacheKey, registration, WHOIS_CACHE_TTL_MS);
  }

  return res.status(200).json({
    domain,
    tookMs: Date.now() - started,
    total: hosts.length,
    subdomains: hosts,
    sources: reports,
    wildcard,
    cached,
    registration,
  });
}
