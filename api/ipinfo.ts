import type { VercelRequest, VercelResponse } from "@vercel/node";
import { isIP } from "node:net";
import { lookupIpInfoBatch } from "../lib/ipinfo.js";
import { clientIp, rateLimit } from "../lib/ratelimit.js";

export const config = { maxDuration: 30 };

const LIMIT = 30;
const WINDOW_MS = 60_000;

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "POST only." });
  }

  const limited = rateLimit(`ipinfo:${clientIp(req)}`, LIMIT, WINDOW_MS);
  if (!limited.ok) {
    res.setHeader("retry-after", String(limited.retryAfter));
    return res.status(429).json({ error: "Too many requests. Try again shortly." });
  }

  const body = req.body as { ips?: unknown } | undefined;
  if (!body || !Array.isArray(body.ips)) {
    return res.status(400).json({ error: "Send a JSON body with an ips array." });
  }

  const ips = [...new Set(body.ips.map((ip) => String(ip).trim()))].filter((ip) => isIP(ip) !== 0).slice(0, 60);
  if (ips.length === 0) {
    return res.status(200).json({ results: {} });
  }

  const results = await lookupIpInfoBatch(ips);
  return res.status(200).json({ results });
}
