import dns from "node:dns";
import { fetchJson, fetchText } from "./net.js";
import { COMMON_SUBDOMAINS } from "./wordlist.js";

export type SourceName =
  | "crt.sh"
  | "HackerTarget"
  | "AlienVault OTX"
  | "Anubis"
  | "CertSpotter"
  | "urlscan.io"
  | "RapidDNS"
  | "VirusTotal"
  | "SecurityTrails"
  | "Common names (DNS)";

// Serverless functions run under a hard wall-clock budget. Every source is capped to this,
// run in parallel via Promise.allSettled below, so one slow or overloaded source (crt.sh in
// particular) can never block — or blow past the platform's own timeout for — the whole
// request. A source that misses the cap just reports as failed; the others still return.
const SOURCE_TIMEOUT_MS = 9000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

/** True if `name` resolves to any A/AAAA record, tried directly over DNS (no third party). */
async function resolves(name: string): Promise<boolean> {
  try {
    const addrs = await withTimeout(dns.promises.resolve4(name), 2500);
    if (addrs.length > 0) return true;
  } catch {
    // fall through to AAAA
  }
  try {
    const addrs = await withTimeout(dns.promises.resolve6(name), 2500);
    return addrs.length > 0;
  } catch {
    return false;
  }
}

/** Resolves a wordlist of candidate hostnames with bounded concurrency, independent of any
 *  certificate-transparency or passive-DNS index. This is what finds subdomains on domains
 *  (often ccTLDs with little public CT-log coverage) the other sources below miss entirely. */
async function bruteForceDns(domain: string, words: string[], concurrency = 30): Promise<string[]> {
  const queue = [...words];
  const found: string[] = [];
  const worker = async () => {
    while (queue.length > 0) {
      const word = queue.shift();
      if (!word) return;
      const host = `${word}.${domain}`;
      if (await resolves(host)) found.push(host);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return found;
}

export type SourceReport = {
  name: SourceName;
  ok: boolean;
  count: number;
  error?: string;
};

type SourceResult = { hosts: string[] };

type Source = {
  name: SourceName;
  enabled: () => boolean;
  run: (domain: string) => Promise<SourceResult>;
};

const SOURCES: Source[] = [
  {
    // Certificate Transparency logs
    name: "crt.sh",
    enabled: () => true,
    run: async (domain) => {
      // crt.sh is notoriously slow for busy domains; a single bounded attempt (capped by the
      // shared SOURCE_TIMEOUT_MS race below) beats a sequential retry that could double the
      // wait past the platform's own function timeout.
      const url = `https://crt.sh/?q=%25.${encodeURIComponent(domain)}&output=json`;
      const rows = await fetchJson<{ name_value: string }[]>(url, {}, SOURCE_TIMEOUT_MS);
      return { hosts: rows.flatMap((r) => r.name_value.split("\n")) };
    },
  },
  {
    // Certificate Transparency, independent of crt.sh
    name: "CertSpotter",
    enabled: () => true,
    run: async (domain) => {
      const rows = await fetchJson<{ dns_names?: string[] }[]>(
        `https://api.certspotter.com/v1/issuances?domain=${encodeURIComponent(
          domain
        )}&include_subdomains=true&expand=dns_names`,
        {},
        20000
      );
      return { hosts: (Array.isArray(rows) ? rows : []).flatMap((r) => r.dns_names ?? []) };
    },
  },
  {
    // Hostnames seen by urlscan.io scans
    name: "urlscan.io",
    enabled: () => true,
    run: async (domain) => {
      const data = await fetchJson<{
        results?: { page?: { domain?: string }; task?: { domain?: string } }[];
      }>(`https://urlscan.io/api/v1/search/?q=domain%3A${encodeURIComponent(domain)}&size=100`);
      return {
        hosts: (data.results ?? []).flatMap((r) => [r.page?.domain ?? "", r.task?.domain ?? ""]),
      };
    },
  },
  {
    name: "RapidDNS",
    enabled: () => true,
    run: async (domain) => {
      const html = await fetchText(
        `https://rapiddns.io/subdomain/${encodeURIComponent(domain)}?full=1`,
        20000
      );
      const escaped = domain.replace(/\./g, "\\.");
      const matches = html.match(new RegExp(`[a-z0-9][a-z0-9._-]*\\.${escaped}`, "gi")) ?? [];
      return { hosts: matches };
    },
  },
  {
    name: "HackerTarget",
    enabled: () => true,
    run: async (domain) => {
      const text = await fetchText(
        `https://api.hackertarget.com/hostsearch/?q=${encodeURIComponent(domain)}`
      );
      if (/^error|API count exceeded/i.test(text)) throw new Error(text.slice(0, 80));
      return { hosts: text.split("\n").map((line) => line.split(",")[0]) };
    },
  },
  {
    name: "AlienVault OTX",
    enabled: () => true,
    run: async (domain) => {
      const data = await fetchJson<{ passive_dns?: { hostname: string }[] }>(
        `https://otx.alienvault.com/api/v1/indicators/domain/${encodeURIComponent(domain)}/passive_dns`
      );
      return { hosts: (data.passive_dns ?? []).map((r) => r.hostname) };
    },
  },
  {
    name: "Anubis",
    enabled: () => true,
    run: async (domain) => {
      const data = await fetchJson<string[]>(
        `https://jldc.me/anubis/subdomains/${encodeURIComponent(domain)}`
      );
      return { hosts: Array.isArray(data) ? data : [] };
    },
  },
  {
    name: "VirusTotal",
    enabled: () => Boolean(process.env.VIRUSTOTAL_API_KEY),
    run: async (domain) => {
      const hosts: string[] = [];
      let url: string | null = `https://www.virustotal.com/api/v3/domains/${encodeURIComponent(
        domain
      )}/subdomains?limit=40`;
      for (let page = 0; url && page < 5; page++) {
        const data: { data?: { id: string }[]; links?: { next?: string } } = await fetchJson(url, {
          headers: { "x-apikey": process.env.VIRUSTOTAL_API_KEY as string },
        });
        hosts.push(...(data.data ?? []).map((d) => d.id));
        url = data.links?.next ?? null;
      }
      return { hosts };
    },
  },
  {
    name: "Common names (DNS)",
    enabled: () => true,
    run: async (domain) => ({ hosts: await bruteForceDns(domain, COMMON_SUBDOMAINS) }),
  },
  {
    name: "SecurityTrails",
    enabled: () => Boolean(process.env.SECURITYTRAILS_API_KEY),
    run: async (domain) => {
      const data = await fetchJson<{ subdomains?: string[] }>(
        `https://api.securitytrails.com/v1/domain/${encodeURIComponent(domain)}/subdomains`,
        { headers: { apikey: process.env.SECURITYTRAILS_API_KEY as string } }
      );
      return { hosts: (data.subdomains ?? []).map((s) => `${s}.${domain}`) };
    },
  },
];

export type Discovered = { host: string; sources: SourceName[] };

export async function discoverSubdomains(domain: string) {
  const active = SOURCES.filter((s) => s.enabled());
  const settled = await Promise.allSettled(active.map((s) => withTimeout(s.run(domain), SOURCE_TIMEOUT_MS)));

  const found = new Map<string, Set<SourceName>>();
  const reports: SourceReport[] = [];

  settled.forEach((result, i) => {
    const name = active[i].name;
    if (result.status === "rejected") {
      const message =
        result.reason instanceof Error
          ? result.reason.name === "AbortError"
            ? "timed out"
            : result.reason.message
          : "failed";
      reports.push({ name, ok: false, count: 0, error: message });
      return;
    }
    let count = 0;
    for (const raw of result.value.hosts) {
      const host = raw.trim().toLowerCase().replace(/^\*\./, "").replace(/\.$/, "");
      if (!host || host.includes("*") || host.includes(" ")) continue;
      if (host !== domain && !host.endsWith(`.${domain}`)) continue;
      if (!found.has(host)) found.set(host, new Set());
      found.get(host)!.add(name);
      count++;
    }
    reports.push({ name, ok: true, count });
  });

  const hosts: Discovered[] = [...found.entries()]
    .map(([host, sources]) => ({ host, sources: [...sources] }))
    .sort((a, b) => a.host.localeCompare(b.host));

  return { hosts, reports };
}
