import type { Dict } from "../lib/i18n";
import { fill } from "../lib/i18n";
import { confidenceOf, Discovered, ProbeResult, categorize, securityGrade } from "../lib/types";
import "./ResultsTable.css";

function GradeBadge({ probe, t }: { probe?: ProbeResult; t: Dict }) {
  const result = securityGrade(probe);
  if (!result) return null;
  const { grade, score } = result;
  const cls =
    grade === "A+" || grade === "A" ? "badge-ok" : grade === "B" || grade === "C" ? "badge-warn" : "badge-bad";
  return (
    <span title={fill(t.gradeHint, { score })} className={`badge ${cls} mono`}>
      {grade}
    </span>
  );
}

function SecurityCell({ probe, t }: { probe?: ProbeResult; t: Dict }) {
  const headers = probe?.securityHeaders;
  const cert = probe?.tlsDaysLeft;

  if (!headers && cert === undefined) return <span className="text-faint">—</span>;

  const score = headers?.present.length ?? 0;
  const headerColor = score >= 5 ? "badge-ok" : score >= 3 ? "badge-warn" : "badge-bad";

  const tlsTitle =
    probe?.tlsProtocol || probe?.tlsCipher ? `${probe?.tlsProtocol ?? "?"} · ${probe?.tlsCipher ?? "?"}` : undefined;
  const certCls = cert !== undefined && cert !== null && cert < 0 ? "badge-bad" : cert !== undefined && cert !== null && cert < 14 ? "badge-warn" : probe?.tlsWeak ? "badge-warn" : "badge-neutral";

  return (
    <div className="cell-chips">
      <GradeBadge probe={probe} t={t} />
      {headers && (
        <span
          title={headers.missing.length > 0 ? fill(t.securityMissing, { list: headers.missing.join(", ") }) : t.securityGood}
          className={`badge ${headerColor} mono`}
        >
          {score}/6
        </span>
      )}
      {typeof cert === "number" && (
        <span title={tlsTitle} className={`badge ${certCls}`}>
          {cert < 0 ? t.certExpired : fill(t.certDaysLeft, { n: cert })}
          {probe?.tlsWeak ? ` · ${t.tlsWeakBadge}` : ""}
        </span>
      )}
    </div>
  );
}

function SignalsCell({ probe, t }: { probe?: ProbeResult; t: Dict }) {
  const chips: { key: string; label: string; cls: string; title?: string }[] = [];
  if (probe?.takeover?.vulnerable) {
    chips.push({
      key: "takeover",
      label: fill(t.takeoverBadge, { service: probe.takeover.service ?? "?" }),
      cls: "badge-bad",
      title: t.takeoverHint,
    });
  }
  if (probe?.robots?.robotsTxt) chips.push({ key: "robots", label: t.robotsYes, cls: "badge-neutral" });
  if (probe?.robots?.sitemapXml) chips.push({ key: "sitemap", label: t.sitemapYes, cls: "badge-neutral" });
  if (chips.length === 0) return <span className="text-faint">—</span>;
  return (
    <div className="cell-chips">
      {chips.map((c) => (
        <span key={c.key} title={c.title} className={`badge ${c.cls}`}>
          {c.label}
        </span>
      ))}
    </div>
  );
}

function ConfidenceDot({ count, t }: { count: number; t: Dict }) {
  const level = confidenceOf(count);
  const cls = level === "high" ? "dot-ok" : level === "medium" ? "dot-warn" : "dot-faint";
  const label = level === "high" ? t.confidenceHigh : level === "medium" ? t.confidenceMedium : t.confidenceLow;
  return (
    <span title={`${label} — ${t.confidenceHint}`} className="confidence-dot-wrap">
      <span className={`dot dot-sm ${cls}`} aria-hidden="true" />
    </span>
  );
}

export type SortKey = "host" | "status" | "ip";
export type SortState = { key: SortKey; dir: "asc" | "desc" };

function StatusCell({ probe, t }: { probe?: ProbeResult; t: Dict }) {
  const category = categorize(probe);
  if (category === "pending") {
    return <span className="text-faint">{t.pending}…</span>;
  }
  if (category === "none") {
    return (
      <span className="text-faint" title={probe?.error}>
        {t.noResponse}
      </span>
    );
  }
  const status = probe!.status as number;
  const color = status >= 500 ? "dot-bad" : status >= 400 ? "dot-warn" : status >= 300 ? "dot-redir" : "dot-ok";
  return (
    <span className="status-cell mono" title={probe?.redirect ? `→ ${probe.redirect}` : undefined}>
      <span className={`dot ${color}`} aria-hidden="true" />
      {status}
    </span>
  );
}

function HostCell({
  host,
  domain,
  notable,
  notableTooltip,
}: {
  host: string;
  domain: string;
  notable: boolean;
  notableTooltip: string;
}) {
  const prefix = host === domain ? "" : host.slice(0, host.length - domain.length);
  return (
    <span className="host-cell mono">
      {notable && <span title={notableTooltip} className="dot dot-sm dot-signal" aria-label={notableTooltip} />}
      <span>
        <span className="host-cell-prefix">{prefix}</span>
        <span className={prefix ? "text-faint" : "host-cell-prefix"}>{domain}</span>
      </span>
    </span>
  );
}

export default function ResultsTable({
  rows,
  probes,
  domain,
  t,
  sort,
  onSort,
  visible,
  onMore,
  notableHosts,
  ipInfo,
}: {
  rows: Discovered[];
  probes: Record<string, ProbeResult>;
  domain: string;
  t: Dict;
  sort: SortState;
  onSort: (key: SortKey) => void;
  visible: number;
  onMore: () => void;
  notableHosts: Set<string>;
  ipInfo?: Record<string, { org: string | null; country: string | null }>;
}) {
  const shown = rows.slice(0, visible);
  const remaining = rows.length - shown.length;

  const header = (key: SortKey, label: string) => (
    <th scope="col" aria-sort={sort.key === key ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => onSort(key)} className="th-sort-btn">
        {label}
        <span aria-hidden="true" className={sort.key === key ? "th-sort-arrow-active" : "th-sort-arrow"}>
          {sort.key === key && sort.dir === "desc" ? "▼" : "▲"}
        </span>
      </button>
    </th>
  );

  return (
    <div>
      <div className="table-scroll">
        <table className="results-table">
          <thead>
            <tr>
              {header("host", t.colHost)}
              {header("status", t.colStatus)}
              {header("ip", t.colIp)}
              <th scope="col">{t.colTech}</th>
              <th scope="col">{t.colAsn}</th>
              <th scope="col">{t.colSecurity}</th>
              <th scope="col">{t.colSignals}</th>
              <th scope="col" title={t.confidenceHint}>
                {t.colSources}
              </th>
              <th scope="col" aria-hidden="true" />
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => {
              const probe = probes[row.host];
              const tech = probe?.tech.length ? probe.tech.join(", ") : probe?.server ?? "";
              const extraIps = probe && probe.ips.length > 1 ? ` +${probe.ips.length - 1}` : "";
              const isNotable = notableHosts.has(row.host);
              return (
                <tr key={row.host} className={isNotable ? "row-notable" : ""}>
                  <td>
                    <HostCell host={row.host} domain={domain} notable={isNotable} notableTooltip={t.notableTooltip} />
                    {probe?.title ? (
                      <div className="host-title text-faint" title={probe.title}>
                        {probe.title}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    <StatusCell probe={probe} t={t} />
                  </td>
                  <td className="mono text-soft">
                    {probe?.ips[0] ? `${probe.ips[0]}${extraIps}` : <span className="text-faint">—</span>}
                  </td>
                  <td className="text-soft">{tech || <span className="text-faint">—</span>}</td>
                  <td className="text-soft asn-cell">
                    {(() => {
                      const info = probe?.ips[0] ? ipInfo?.[probe.ips[0]] : undefined;
                      if (!info || (!info.org && !info.country)) return <span className="text-faint">—</span>;
                      return (
                        <span>
                          {info.org ? (
                            <span className="asn-org" title={info.org}>
                              {info.org}
                            </span>
                          ) : null}
                          {info.country ? <span className="text-faint">{info.country}</span> : null}
                        </span>
                      );
                    })()}
                  </td>
                  <td>
                    <SecurityCell probe={probe} t={t} />
                  </td>
                  <td>
                    <SignalsCell probe={probe} t={t} />
                  </td>
                  <td className="text-faint">
                    <span className="sources-cell">
                      <ConfidenceDot count={row.sources.length} t={t} />
                      {row.sources.join(", ")}
                    </span>
                  </td>
                  <td className="open-cell">
                    <a
                      href={`https://${row.host}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={fill(t.open, { host: row.host })}
                      className="open-link"
                    >
                      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                        <path
                          d="M5 2.5H2.5v9h9V9M8 2.5h3.5V6M11.5 2.5 6.5 7.5"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </a>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {remaining > 0 && (
        <div className="show-more-row">
          <button type="button" onClick={onMore} className="btn btn-outline">
            {fill(t.showMore, { n: Math.min(200, remaining) })}
          </button>
        </div>
      )}
    </div>
  );
}
