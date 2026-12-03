import type { VercelRequest, VercelResponse } from "@vercel/node";
import { cacheGet, cacheSet } from "../lib/cache.js";
import { checkWildcardDns, normalizeDomain } from "../lib/net.js";
import { discoverSubdomains, Discovered, SourceReport } from "../lib/sources.js";
import { clientIp, rateLimit } from "../lib/ratelimit.js";
import { DomainExpiry, lookupDomainExpiry } from "../lib/whois.js";

export const config = { maxDuration: 60 };

const CACHE_TTL_MS = 10 * 60_000;
// The registration's renewal date barely ever changes, so it's worth caching far longer
// than the subdomain list, independently of it.
const WHOIS_CACHE_TTL_MS = 24 * 60 * 60_000;
// RDAP registries can be slow or unresponsive for some TLDs; this is a "nice to have" next to
// the subdomain search itself, so it gets a short, hard budget rather than risking the whole
// request timing out on a registry that never answers.
const WHOIS_TIMEOUT_MS = 6000;

type CachedResult = {
  hosts: Discovered[];
  reports: SourceReport[];
  wildcard: { detected: boolean; ips: string[] };
};

function withFallback<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      }
    );
  });
}

async function getDiscovery(domain: string): Promise<CachedResult & { cached: boolean }> {
  const cacheKey = `subdomains:${domain}`;
  const cached = cacheGet<CachedResult>(cacheKey);
  if (cached) return { ...cached, cached: true };

  const [discovery, wildcard] = await Promise.all([discoverSubdomains(domain), checkWildcardDns(domain)]);
  const result: CachedResult = { hosts: discovery.hosts, reports: discovery.reports, wildcard };
  const hasAnyData = result.hosts.length > 0 || result.reports.some((r) => r.ok);
  if (hasAnyData) cacheSet(cacheKey, result, CACHE_TTL_MS);
  return { ...result, cached: false };
}

async function getRegistration(domain: string): Promise<DomainExpiry> {
  const whoisCacheKey = `whois:${domain}`;
  const cached = cacheGet<DomainExpiry>(whoisCacheKey);
  if (cached) return cached;

  const registration = await withFallback(lookupDomainExpiry(domain), WHOIS_TIMEOUT_MS, {
    expiresAt: null,
    registrar: null,
    error: "lookup timed out",
  });
  if (registration.expiresAt) cacheSet(whoisCacheKey, registration, WHOIS_CACHE_TTL_MS);
  return registration;
}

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

  // Discovery (bounded to ~9s per source, run in parallel) and the registration/whois lookup
  // (bounded to 6s) are independent of each other, so they run side by side instead of one
  // after another — keeping the whole request's worst case close to the slower of the two
  // instead of their sum.
  const [{ hosts, reports, wildcard, cached }, registration] = await Promise.all([
    getDiscovery(domain),
    getRegistration(domain),
  ]);

  if (hosts.length === 0 && reports.every((r) => !r.ok)) {
    return res.status(502).json({
      error: "None of the data sources responded. Check your connection and try again.",
      sources: reports,
    });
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
