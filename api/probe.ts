import type { VercelRequest, VercelResponse } from "@vercel/node";
import { isValidHostname } from "../lib/net.js";
import { probeHost } from "../lib/probe.js";
import { clientIp, rateLimit } from "../lib/ratelimit.js";

export const config = { maxDuration: 60 };

const MAX_HOSTS_PER_REQUEST = 12;

// The UI sends batches of 6 hosts from 4 parallel workers, so one full scan of a large
// domain needs many requests. 120 requests per minute per IP leaves room for that.
const LIMIT = 120;
const WINDOW_MS = 60_000;

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "POST only." });
  }

  const limited = rateLimit(`probe:${clientIp(req)}`, LIMIT, WINDOW_MS);
  if (!limited.ok) {
    res.setHeader("retry-after", String(limited.retryAfter));
    return res.status(429).json({ error: "Too many requests. Try again shortly." });
  }

  const body = req.body as { hosts?: unknown } | undefined;
  if (!body || !Array.isArray(body.hosts)) {
    return res.status(400).json({ error: "Send a JSON body with a hosts array." });
  }

  const hosts = [...new Set(body.hosts.map((h) => String(h).trim().toLowerCase()))].filter(isValidHostname);

  if (hosts.length === 0 || hosts.length > MAX_HOSTS_PER_REQUEST) {
    return res
      .status(400)
      .json({ error: `Send between 1 and ${MAX_HOSTS_PER_REQUEST} valid hostnames per request.` });
  }

  const results = await Promise.all(hosts.map((h) => probeHost(h)));
  return res.status(200).json({ results });
}
