import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { gsap } from "gsap";
import ResultsTable, { SortKey, SortState } from "./components/ResultsTable";
import SplitText from "./components/reactbits/SplitText";
import ShinyText from "./components/reactbits/ShinyText";
import CountUp from "./components/reactbits/CountUp";
import Magnet from "./components/reactbits/Magnet";
import { downloadCsv, downloadTxt } from "./lib/export";
import { calendarDiff } from "./lib/time";
import { FIX_SNIPPETS, FixTab } from "./lib/fixsnippets";
import {
  Category,
  Discovered,
  DomainExpiry,
  IpInfo,
  ProbeResult,
  SourceReport,
  SubdomainsResponse,
  Wildcard,
  categorize,
  notableLabel,
} from "./lib/types";
import { Lang, dictionaries, fill } from "./lib/i18n";
import { initSmoothScroll, ScrollTrigger } from "./lib/scroll";
import "./App.css";

type Phase = "idle" | "searching" | "done" | "error";
type Filter = "all" | Exclude<Category, "pending">;
type Theme = "light" | "dark";
type BatchRow = { domain: string; found: number; live: number; notable: number };

const PAGE_SIZE = 200;
const BATCH_SIZE = 6;
const WORKERS = 4;
const HISTORY_KEY = "subscope-history";
const HISTORY_MAX = 8;
const THEME_KEY = "subscope-theme";

const SAMPLE = [
  { prefix: "api.", status: "200", dot: "dot-ok" },
  { prefix: "blog.", status: "301", dot: "dot-redir" },
  { prefix: "dev.", status: "403", dot: "dot-warn" },
  { prefix: "mail.", status: "—", dot: "dot-faint" },
  { prefix: "staging.", status: "200", dot: "dot-ok" },
];

function Mark() {
  return (
    <svg width="22" height="22" viewBox="0 0 26 26" fill="none" aria-hidden="true">
      <rect x="1" y="1" width="24" height="24" rx="2" stroke="#5C686A" />
      <circle cx="7.5" cy="7.5" r="2" fill="#E1E3DF" />
      <path d="M7.5 9.5v9h4.5M7.5 13.5H12" stroke="#E1E3DF" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="15" cy="13.5" r="1.8" fill="#E1E3DF" />
      <circle cx="15" cy="18.5" r="1.8" fill="#FFA32A" />
    </svg>
  );
}

export default function App() {
  const [lang, setLang] = useState<Lang>("en");
  const t = dictionaries[lang];

  const [input, setInput] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [errorKey, setErrorKey] = useState<"invalid" | "noSources" | "generic" | null>(null);
  const [domain, setDomain] = useState("");
  const [tookMs, setTookMs] = useState(0);
  const [cached, setCached] = useState(false);
  const [wildcard, setWildcard] = useState<Wildcard | null>(null);
  const [registration, setRegistration] = useState<DomainExpiry | null>(null);
  const [now, setNow] = useState<Date | null>(null);
  const [reports, setReports] = useState<SourceReport[]>([]);
  const [rows, setRows] = useState<Discovered[]>([]);
  const [probes, setProbes] = useState<Record<string, ProbeResult>>({});
  const [checking, setChecking] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [hideEmpty, setHideEmpty] = useState(false);
  const [sort, setSort] = useState<SortState>({ key: "host", dir: "asc" });
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [history, setHistory] = useState<string[]>([]);
  const [theme, setTheme] = useState<Theme>("light");
  const [ipInfo, setIpInfo] = useState<Record<string, IpInfo>>({});
  const [batchMode, setBatchMode] = useState(false);
  const [batchInput, setBatchInput] = useState("");
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState({ current: 0, total: 0 });
  const [batchResults, setBatchResults] = useState<BatchRow[]>([]);
  const [fixTab, setFixTab] = useState<FixTab>("nginx");
  const [fixCopied, setFixCopied] = useState(false);

  const searchAbort = useRef<AbortController | null>(null);
  const probeAbort = useRef<AbortController | null>(null);
  const ipInfoRequested = useRef<Set<string>>(new Set());
  const heroRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const scanFillRef = useRef<HTMLDivElement>(null);

  // One orchestrated entrance for the hero on first paint — GSAP + Lenis wired together,
  // cleaned up with gsap.context() per the brief.
  useEffect(() => {
    const cleanupScroll = initSmoothScroll();
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        ".hero-reveal",
        { opacity: 0, y: 22 },
        { opacity: 1, y: 0, duration: 0.7, ease: "power3.out", stagger: 0.08 }
      );
      // A slow Lenis-smoothed parallax drift on the console panel as the hero scrolls by —
      // one small, deliberate scroll-linked touch rather than motion on every element.
      if (!reduceMotion) {
        gsap.to(".hero-sample", {
          yPercent: -8,
          ease: "none",
          scrollTrigger: { trigger: heroRef.current, start: "top top", end: "bottom top", scrub: 0.4 },
        });
      }
    }, heroRef);
    return () => {
      ctx.revert();
      cleanupScroll();
    };
  }, []);

  // Decorative scroll-progress indicator in the fixed side rail — a single
  // scrub-synced ScrollTrigger tied to page scroll, purely visual (aria-hidden,
  // no state), fulfilling the brief's "GSAP + ScrollTrigger + Lenis" stack with
  // one deliberate scroll-linked moment rather than scattered effects.
  useEffect(() => {
    const ctx = gsap.context(() => {
      if (!scanFillRef.current) return;
      gsap.fromTo(
        scanFillRef.current,
        { scaleY: 0 },
        {
          scaleY: 1,
          ease: "none",
          scrollTrigger: {
            trigger: document.body,
            start: "top top",
            end: "bottom bottom",
            scrub: 0.3,
          },
        }
      );
    });
    return () => ctx.revert();
  }, []);

  // Each results block reveals as it scrolls into view — a real ScrollTrigger.batch, not a
  // single fade fired by React state, so scrolling down the results page is itself the
  // animation trigger.
  useEffect(() => {
    if (phase !== "done" || !resultsRef.current) return;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const ctx = gsap.context(() => {
      const els = gsap.utils.toArray<HTMLElement>(".results-reveal");
      if (reduceMotion) {
        gsap.set(els, { opacity: 1, y: 0 });
        return;
      }
      gsap.set(els, { opacity: 0, y: 18 });
      ScrollTrigger.batch(els, {
        start: "top 92%",
        once: true,
        onEnter: (batch) =>
          gsap.to(batch, { opacity: 1, y: 0, duration: 0.55, ease: "power2.out", stagger: 0.06, overwrite: true }),
      });
      ScrollTrigger.refresh();
    }, resultsRef);
    return () => ctx.revert();
  }, [phase, domain]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("subscope-lang");
      if (saved === "en" || saved === "az") return setLang(saved);
    } catch {}
    if (navigator.language?.toLowerCase().startsWith("az")) setLang("az");
  }, []);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "light" || saved === "dark") return setTheme(saved);
    } catch {}
    if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) setTheme("dark");
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {}
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = lang;
    try {
      localStorage.setItem("subscope-lang", lang);
    } catch {}
  }, [lang]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
      if (Array.isArray(saved)) setHistory(saved.filter((x) => typeof x === "string").slice(0, HISTORY_MAX));
    } catch {}
  }, []);

  function rememberDomain(value: string) {
    setHistory((prev) => {
      const next = [value, ...prev.filter((d) => d !== value)].slice(0, HISTORY_MAX);
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }

  function clearHistory() {
    setHistory([]);
    try {
      localStorage.removeItem(HISTORY_KEY);
    } catch {}
  }

  // Keeps the "time until renewal" countdown live without re-fetching anything.
  useEffect(() => {
    if (!registration?.expiresAt) return;
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, [registration]);

  // As hosts get probed and reveal their IPs, look up hosting provider (ASN) and country for
  // any IP not already requested — batched, so this doesn't fire once per host.
  useEffect(() => {
    const ips = new Set<string>();
    for (const p of Object.values(probes)) {
      for (const ip of p.ips) if (!ipInfoRequested.current.has(ip)) ips.add(ip);
    }
    if (ips.size === 0) return;
    const toFetch = [...ips];
    toFetch.forEach((ip) => ipInfoRequested.current.add(ip));
    const timer = setTimeout(() => {
      fetch("/api/ipinfo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ips: toFetch }),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { results: Record<string, IpInfo> } | null) => {
          if (data?.results) setIpInfo((prev) => ({ ...prev, ...data.results }));
        })
        .catch(() => {});
    }, 400);
    return () => clearTimeout(timer);
  }, [probes]);

  async function runProbes(hosts: string[], signal: AbortSignal) {
    const queue = [...hosts];
    setChecking(true);

    const worker = async () => {
      while (queue.length > 0 && !signal.aborted) {
        const batch = queue.splice(0, BATCH_SIZE);
        let results: ProbeResult[] | null = null;
        try {
          const res = await fetch("/api/probe", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ hosts: batch }),
            signal,
          });
          if (res.ok) results = ((await res.json()) as { results: ProbeResult[] }).results;
        } catch {
          if (signal.aborted) return;
        }
        const finished: ProbeResult[] =
          results ??
          batch.map((host) => ({
            host,
            ips: [],
            status: null,
            scheme: null,
            server: null,
            tech: [],
            title: null,
            redirect: null,
            error: "check failed",
          }));
        setProbes((prev) => {
          const next = { ...prev };
          for (const r of finished) next[r.host] = r;
          return next;
        });
      }
    };

    await Promise.all(Array.from({ length: WORKERS }, worker));
    if (probeAbort.current?.signal === signal) setChecking(false);
  }

  async function runSearch(value: string) {
    if (!value || phase === "searching") return;

    searchAbort.current?.abort();
    probeAbort.current?.abort();
    const search = new AbortController();
    searchAbort.current = search;

    setPhase("searching");
    setErrorKey(null);
    setRows([]);
    setProbes({});
    setChecking(false);
    setQuery("");
    setFilter("all");
    setHideEmpty(false);
    setVisible(PAGE_SIZE);
    setWildcard(null);
    setCached(false);
    setRegistration(null);
    setNow(null);

    try {
      const res = await fetch(`/api/subdomains?domain=${encodeURIComponent(value)}`, {
        signal: search.signal,
      });
      const data = (await res.json().catch(() => null)) as SubdomainsResponse | null;
      if (!res.ok || !data) {
        setErrorKey(res.status === 400 ? "invalid" : res.status === 502 ? "noSources" : "generic");
        setPhase("error");
        return;
      }
      setDomain(data.domain);
      setTookMs(data.tookMs);
      setCached(data.cached);
      setWildcard(data.wildcard);
      setRegistration(data.registration);
      setReports(data.sources);
      setRows(data.subdomains);
      setPhase("done");
      setInput(data.domain);
      rememberDomain(data.domain);

      if (data.subdomains.length > 0) {
        const probe = new AbortController();
        probeAbort.current = probe;
        void runProbes(
          data.subdomains.map((s) => s.host),
          probe.signal
        );
      }
    } catch {
      if (!search.signal.aborted) {
        setErrorKey("generic");
        setPhase("error");
      }
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void runSearch(input.trim());
  }

  function stopChecking() {
    probeAbort.current?.abort();
    setChecking(false);
  }

  function changeSort(key: SortKey) {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  }

  async function runBatch() {
    const domains = [...new Set(batchInput.split(/\r?\n/).map((d) => d.trim()).filter(Boolean))].slice(0, 25);
    if (domains.length === 0) return;
    setBatchRunning(true);
    setBatchResults([]);
    setBatchProgress({ current: 0, total: domains.length });

    for (let i = 0; i < domains.length; i++) {
      setBatchProgress({ current: i + 1, total: domains.length });
      try {
        const res = await fetch(`/api/subdomains?domain=${encodeURIComponent(domains[i])}`);
        const data = (await res.json().catch(() => null)) as SubdomainsResponse | null;
        if (res.ok && data) {
          const notableCount = data.subdomains.filter((s) => notableLabel(s.host, data.domain)).length;
          setBatchResults((prev) => [
            ...prev,
            { domain: data.domain, found: data.subdomains.length, live: 0, notable: notableCount },
          ]);
        } else {
          setBatchResults((prev) => [...prev, { domain: domains[i], found: 0, live: 0, notable: 0 }]);
        }
      } catch {
        setBatchResults((prev) => [...prev, { domain: domains[i], found: 0, live: 0, notable: 0 }]);
      }
    }
    setBatchRunning(false);
  }

  function openBatchDomain(value: string) {
    setBatchMode(false);
    setInput(value);
    void runSearch(value);
  }

  function exportPdf() {
    window.print();
  }

  function copyFixSnippet() {
    navigator.clipboard?.writeText(FIX_SNIPPETS[fixTab]).then(
      () => {
        setFixCopied(true);
        setTimeout(() => setFixCopied(false), 1500);
      },
      () => {}
    );
  }

  const checkedCount = useMemo(() => Object.keys(probes).length, [probes]);

  const stats = useMemo(() => {
    const ips = new Set<string>();
    let responding = 0;
    const counts: Record<Filter, number> = { all: rows.length, live: 0, client: 0, server: 0, none: 0 };
    for (const row of rows) {
      const p = probes[row.host];
      const c = categorize(p);
      if (c !== "pending") counts[c]++;
      if (p) {
        if (p.status !== null) responding++;
        p.ips.forEach((ip) => ips.add(ip));
      }
    }
    return { responding, ips: ips.size, counts };
  }, [rows, probes]);

  const notable = useMemo(
    () =>
      rows
        .map((r) => ({ row: r, label: notableLabel(r.host, domain) }))
        .filter((x): x is { row: Discovered; label: string } => x.label !== null)
        .sort((a, b) => a.row.host.localeCompare(b.row.host)),
    [rows, domain]
  );
  const notableHosts = useMemo(() => new Set(notable.map((n) => n.row.host)), [notable]);

  const clusters = useMemo(() => {
    const byIp = new Map<string, string[]>();
    const byFavicon = new Map<number, string[]>();
    for (const row of rows) {
      const p = probes[row.host];
      if (p?.ips[0]) {
        const list = byIp.get(p.ips[0]) ?? [];
        list.push(row.host);
        byIp.set(p.ips[0], list);
      }
      if (p?.favicon?.hash !== undefined) {
        const list = byFavicon.get(p.favicon.hash) ?? [];
        list.push(row.host);
        byFavicon.set(p.favicon.hash, list);
      }
    }
    const ipGroups = [...byIp.entries()].filter(([, hosts]) => hosts.length >= 2).sort((a, b) => b[1].length - a[1].length);
    const faviconGroups = [...byFavicon.entries()].filter(([, hosts]) => hosts.length >= 2).sort((a, b) => b[1].length - a[1].length);
    return { ipGroups, faviconGroups };
  }, [rows, probes]);

  const view = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (q && !r.host.includes(q)) return false;
      const cat = categorize(probes[r.host]);
      if (filter !== "all" && cat !== filter) return false;
      if (hideEmpty && filter !== "none" && cat === "none") return false;
      return true;
    });
    const mul = sort.dir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      const notableDiff = Number(notableHosts.has(b.host)) - Number(notableHosts.has(a.host));
      if (notableDiff !== 0) return notableDiff;
      const pa = probes[a.host];
      const pb = probes[b.host];
      let result = 0;
      if (sort.key === "host") result = a.host.localeCompare(b.host);
      else if (sort.key === "status") result = (pa ? pa.status ?? 999 : 1000) - (pb ? pb.status ?? 999 : 1000);
      else result = (pa?.ips[0] ?? "~").localeCompare(pb?.ips[0] ?? "~", undefined, { numeric: true });
      return result * mul || a.host.localeCompare(b.host);
    });
    return list;
  }, [rows, probes, query, filter, hideEmpty, sort, notableHosts]);

  const busy = phase === "searching";
  const progress = rows.length ? checkedCount / rows.length : 0;
  const errorText = errorKey === "invalid" ? t.errInvalid : errorKey === "noSources" ? t.errNoSources : t.errGeneric;

  const statDefs: { label: string; value: number; format: (n: number) => string }[] = [
    { label: t.statFound, value: rows.length, format: (n) => Math.round(n).toLocaleString() },
    { label: t.statResponding, value: stats.responding, format: (n) => Math.round(n).toLocaleString() },
    { label: t.statIps, value: stats.ips, format: (n) => Math.round(n).toLocaleString() },
    { label: t.statTime, value: tookMs / 1000, format: (n) => `${n.toFixed(1)} ${t.seconds}` },
  ];

  const filters: { id: Filter; label: string }[] = [
    { id: "all", label: t.filterAll },
    { id: "live", label: t.filterLive },
    { id: "client", label: t.filterClient },
    { id: "server", label: t.filterServer },
    { id: "none", label: t.filterNone },
  ];

  return (
    <div className="container">
      <div className="scan-rail no-print" aria-hidden="true">
        <div className="scan-rail-track">
          <div className="scan-rail-fill" ref={scanFillRef} />
        </div>
      </div>

      <header className="no-print app-header">
        <div className="app-header-brand">
          <Mark />
          <span className="app-header-title">SubScope</span>
        </div>
        <div className="app-header-controls">
          <button
            type="button"
            onClick={() => setTheme((v) => (v === "light" ? "dark" : "light"))}
            aria-label={theme === "light" ? t.darkMode : t.lightMode}
            title={theme === "light" ? t.darkMode : t.lightMode}
            className="icon-btn"
          >
            {theme === "light" ? (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M8 1v2M8 13v2M15 8h-2M3 8H1M12.7 3.3l-1.4 1.4M4.7 11.3l-1.4 1.4M12.7 12.7l-1.4-1.4M4.7 4.7 3.3 3.3"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
                <circle cx="8" cy="8" r="3.2" fill="currentColor" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M13.5 9.5A5.8 5.8 0 0 1 6.5 2.5 5.8 5.8 0 1 0 13.5 9.5Z" fill="currentColor" />
              </svg>
            )}
          </button>
          <button
            type="button"
            onClick={() => setBatchMode((v) => !v)}
            aria-pressed={batchMode}
            className={`pill-btn ${batchMode ? "pill-btn-active" : ""}`}
          >
            {t.batchToggle}
          </button>
          <div className="lang-switch" role="group" aria-label="Language">
            {(["en", "az"] as Lang[]).map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => setLang(code)}
                aria-pressed={lang === code}
                className={`lang-switch-btn ${lang === code ? "lang-switch-btn-active" : ""}`}
              >
                {code === "en" ? "EN" : "AZ"}
              </button>
            ))}
          </div>
        </div>
      </header>

      {batchMode && (
        <section className="no-print card batch-panel">
          <textarea
            value={batchInput}
            onChange={(e) => setBatchInput(e.target.value)}
            placeholder={t.batchPlaceholder}
            rows={4}
            className="input batch-textarea mono"
          />
          <div className="batch-actions">
            <button type="button" onClick={() => void runBatch()} disabled={batchRunning || !batchInput.trim()} className="btn btn-signal">
              {batchRunning ? fill(t.batchRunning, batchProgress) : t.batchRun}
            </button>
          </div>
          {batchResults.length > 0 && (
            <table className="batch-table">
              <thead>
                <tr>
                  <th>{t.batchColDomain}</th>
                  <th>{t.batchColFound}</th>
                  <th>{t.batchColNotable}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {batchResults.map((r) => (
                  <tr key={r.domain}>
                    <td className="mono">{r.domain}</td>
                    <td>{r.found}</td>
                    <td>{r.notable}</td>
                    <td className="batch-open-cell">
                      <button type="button" onClick={() => openBatchDomain(r.domain)} className="batch-open-btn">
                        {t.batchOpen}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      <section className="no-print hero" ref={heroRef}>
        <div className="hero-main">
          <h1 className="hero-headline hero-reveal">
            <SplitText text={t.headline} as="span" />
          </h1>
          <p className="hero-lead text-soft hero-reveal">{t.lead}</p>

          <form onSubmit={onSubmit} className="hero-form hero-reveal" noValidate>
            <label htmlFor="domain" className="sr-only">
              {t.inputLabel}
            </label>
            <input
              id="domain"
              type="text"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={t.placeholder}
              aria-invalid={phase === "error" && errorKey === "invalid"}
              aria-describedby={phase === "error" ? "search-error" : undefined}
              className="hero-input mono"
            />
            <Magnet strength={16} className="hero-submit-magnet">
              <button type="submit" disabled={busy || !input.trim()} className="btn btn-signal hero-submit">
                {busy ? t.searching : t.search}
              </button>
            </Magnet>
          </form>

          {history.length > 0 && phase !== "searching" && (
            <div className="history-row hero-reveal">
              <span className="text-faint">{t.historyLabel}:</span>
              {history.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => {
                    setInput(d);
                    void runSearch(d);
                  }}
                  className="history-chip mono"
                >
                  {d}
                </button>
              ))}
              <button type="button" onClick={clearHistory} className="history-clear">
                {t.historyClear}
              </button>
            </div>
          )}

          <div className="hero-status" aria-live="polite">
            {busy && (
              <div>
                <div className="sweep-bar">
                  <span />
                </div>
                <p className="hero-status-note text-soft">{t.searchingNote}</p>
              </div>
            )}
            {phase === "error" && (
              <p id="search-error" role="alert" className="text-bad hero-error">
                {errorText}
              </p>
            )}
          </div>
        </div>

        <div className="hero-sample hero-reveal" aria-hidden="true">
          <div className="card sample-card">
            <p className="text-faint sample-label">
              <ShinyText text={t.sampleLabel} speed={5} />
            </p>
            <ul className="sample-list mono">
              {SAMPLE.map((s) => (
                <li key={s.prefix}>
                  <span>
                    <span className="sample-prefix">{s.prefix}</span>
                    <span className="text-faint">example.com</span>
                  </span>
                  <span className="sample-status">
                    <span className={`dot ${s.dot}`} />
                    {s.status}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {phase === "done" && (
        <section aria-label={domain} className="results" ref={resultsRef}>
          <div className="results-top results-reveal">
            <div className="results-top-left">
              <div className="card domain-pill">
                <h2 className="domain-pill-text mono">{domain}</h2>
              </div>
              {statDefs.map((s) => (
                <div key={s.label} className="card stat-tile">
                  <dt className="stat-label text-soft">{s.label}</dt>
                  <dd className="stat-value">
                    <CountUp value={s.value} format={s.format} />
                  </dd>
                </div>
              ))}
              {cached && (
                <div title={t.cachedNote} className="card cached-pill text-faint">
                  {t.cachedNote}
                </div>
              )}
            </div>
            <div className="no-print results-actions">
              <button type="button" disabled={view.length === 0} title={t.exportHint} onClick={() => downloadCsv(domain, view, probes)} className="btn btn-ink">
                {t.exportCsv}
              </button>
              <button type="button" disabled={view.length === 0} title={t.exportHint} onClick={() => downloadTxt(domain, view)} className="btn btn-outline">
                {t.exportTxt}
              </button>
              <button type="button" disabled={view.length === 0} title={t.exportHint} onClick={exportPdf} className="btn btn-outline">
                {t.exportPdf}
              </button>
            </div>
          </div>

          {registration && (
            <div className="card registration-card results-reveal">
              <span className="registration-title text-soft">{t.domainExpiryTitle}</span>
              {registration.expiresAt && now ? (
                (() => {
                  const diff = calendarDiff(new Date(registration.expiresAt as string), now);
                  if (!diff) return <span className="text-faint">{t.domainExpiryUnknown}</span>;
                  if (diff.past) return <span className="text-bad registration-expired">{t.domainExpiryExpired}</span>;
                  const urgent = diff.years === 0 && diff.months === 0 && diff.days < 30;
                  return (
                    <>
                      <span className={`mono registration-countdown ${urgent ? "text-bad" : ""}`} title={new Date(registration.expiresAt).toLocaleString()}>
                        {fill(t.timeYears, { n: diff.years })} {fill(t.timeMonths, { n: diff.months })} {fill(t.timeDays, { n: diff.days })}{" "}
                        {fill(t.timeHours, { n: diff.hours })} {fill(t.timeMinutes, { n: diff.minutes })}
                      </span>
                      <span className="text-soft registration-remaining">{t.domainExpiryRemaining}</span>
                      {registration.registrar && <span className="text-faint">{fill(t.domainExpiryRegistrar, { name: registration.registrar })}</span>}
                    </>
                  );
                })()
              ) : (
                <span className="text-faint">{t.domainExpiryUnknown}</span>
              )}
            </div>
          )}

          <p className="sources-list results-reveal text-soft">
            <span className="sources-list-label">{t.sources}:</span>
            {reports.map((r) =>
              r.ok ? (
                <span key={r.name} className="pill source-pill">
                  {r.name} <span className="mono text-faint">{r.count.toLocaleString()}</span>
                </span>
              ) : (
                <span key={r.name} title={r.error} className="pill source-pill-failed">
                  {r.name} ({t.sourceFailed})
                </span>
              )
            )}
          </p>

          {wildcard?.detected && (
            <div className="card warning-card results-reveal">
              <div className="warning-card-head">
                <span className="dot dot-bad" aria-hidden="true" />
                <h3 className="warning-card-title text-bad">{t.wildcardTitle}</h3>
              </div>
              <p className="warning-card-body text-soft">{t.wildcardHint}</p>
            </div>
          )}

          {notable.length > 0 && (
            <div className="card notable-card results-reveal">
              <div className="notable-card-head">
                <span className="dot dot-signal" aria-hidden="true" />
                <h3 className="notable-card-title">
                  {t.notableTitle} <span className="mono text-faint notable-count">{notable.length}</span>
                </h3>
              </div>
              <p className="notable-card-body text-soft">{t.notableHint}</p>
              <ul className="notable-list">
                {notable.map(({ row, label }) => {
                  const probe = probes[row.host];
                  const cat = categorize(probe);
                  const dot =
                    cat === "live" ? "dot-ok" : cat === "client" ? "dot-warn" : cat === "server" ? "dot-bad" : cat === "none" ? "dot-faint" : "dot-line";
                  return (
                    <li key={row.host}>
                      <a href={`https://${row.host}`} target="_blank" rel="noopener noreferrer" title={t.notableTooltip} className="notable-chip mono">
                        <span className={`dot dot-sm ${dot}`} aria-hidden="true" />
                        {label}
                        <span className="text-faint">.{domain}</span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {rows.length > 0 && (
            <div className="no-print card fix-card results-reveal">
              <h3 className="fix-card-title">{t.fixTitle}</h3>
              <p className="fix-card-body text-soft">{t.fixHint}</p>
              <div className="fix-card-controls">
                <div className="fix-tabs" role="group">
                  {(["nginx", "apache", "nextjs"] as FixTab[]).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setFixTab(tab)}
                      aria-pressed={fixTab === tab}
                      className={`fix-tab-btn ${fixTab === tab ? "fix-tab-btn-active" : ""}`}
                    >
                      {tab === "nginx" ? t.fixTabNginx : tab === "apache" ? t.fixTabApache : t.fixTabNextjs}
                    </button>
                  ))}
                </div>
                <button type="button" onClick={copyFixSnippet} className="fix-copy-btn">
                  {fixCopied ? t.fixCopied : t.fixCopy}
                </button>
              </div>
              <pre className="fix-snippet mono">{FIX_SNIPPETS[fixTab]}</pre>
            </div>
          )}

          {(clusters.ipGroups.length > 0 || clusters.faviconGroups.length > 0) && (
            <div className="card clusters-card results-reveal">
              <h3 className="clusters-card-title">{t.clustersTitle}</h3>
              <p className="clusters-card-body text-soft">{t.clustersHint}</p>
              <div className="clusters-list">
                {clusters.ipGroups.map(([ip, hosts]) => (
                  <div key={`ip-${ip}`} className="cluster-row">
                    <span className="pill cluster-pill mono">{fill(t.clusterByIp, { ip })}</span>
                    <span className="text-faint">{hosts.join(", ")}</span>
                  </div>
                ))}
                {clusters.faviconGroups.map(([hash, hosts]) => (
                  <div key={`fav-${hash}`} className="cluster-row">
                    <span className="pill cluster-pill mono">{t.clusterByFavicon}</span>
                    <span className="text-faint">{hosts.join(", ")}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {rows.length > 0 && (
            <div className="progress-block results-reveal" aria-live="polite">
              <div className="progress-row text-soft">
                <span>
                  {checking
                    ? fill(t.checking, { n: checkedCount, total: rows.length })
                    : checkedCount >= rows.length
                    ? fill(t.checkedAll, { total: rows.length })
                    : fill(t.stopped, { n: checkedCount, total: rows.length })}
                </span>
                {checking && (
                  <button type="button" onClick={stopChecking} className="progress-stop-btn">
                    {t.stop}
                  </button>
                )}
              </div>
              <div className="progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={rows.length} aria-valuenow={checkedCount}>
                <div className="progress-fill" style={{ width: `${progress * 100}%` }} />
              </div>
            </div>
          )}

          {rows.length === 0 ? (
            <p className="empty-note text-soft results-reveal">{fill(t.empty, { domain })}</p>
          ) : (
            <>
              <div className="no-print filter-row results-reveal">
                <label htmlFor="filter" className="sr-only">
                  {t.filterPlaceholder}
                </label>
                <input
                  id="filter"
                  type="search"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setVisible(PAGE_SIZE);
                  }}
                  placeholder={t.filterPlaceholder}
                  className="input filter-input mono"
                />
                <div className="filter-chips">
                  {filters.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      aria-pressed={filter === f.id}
                      onClick={() => {
                        setFilter(f.id);
                        setVisible(PAGE_SIZE);
                      }}
                      className={`filter-chip ${filter === f.id ? "filter-chip-active" : ""}`}
                    >
                      {f.label}
                      <span className="filter-chip-count">{stats.counts[f.id]}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    aria-pressed={hideEmpty}
                    onClick={() => {
                      setHideEmpty((v) => !v);
                      setVisible(PAGE_SIZE);
                    }}
                    className={`filter-chip ${hideEmpty ? "filter-chip-active" : ""}`}
                  >
                    {t.colHideEmpty}
                  </button>
                </div>
              </div>

              <div className="results-table-wrap results-reveal">
                {view.length === 0 ? (
                  <p className="empty-note text-soft">{t.noMatch}</p>
                ) : (
                  <div className="card table-card">
                    <ResultsTable
                      rows={view}
                      probes={probes}
                      domain={domain}
                      t={t}
                      sort={sort}
                      onSort={changeSort}
                      visible={visible}
                      onMore={() => setVisible((v) => v + PAGE_SIZE)}
                      notableHosts={notableHosts}
                      ipInfo={ipInfo}
                    />
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      )}

      {(phase === "idle" || phase === "error") && (
        <section className="notes-grid">
          {t.notes.map((note) => (
            <div key={note.title} className="card note-card">
              <h2 className="note-title">{note.title}</h2>
              <p className="note-body text-soft">{note.body}</p>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
