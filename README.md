# SubScope – subdomain finder

React + Vite frontend (GSAP/ScrollTrigger + Lenis for scroll, plain CSS, no UI
framework) with the discovery/probing backend running as plain Vercel
serverless functions under `/api`. Finds subdomains from public sources,
checks which ones respond, and exports the list.

## Stack

- `src/` — React + Vite frontend. GSAP (`gsap`) drives all animation,
  wired to Lenis for smooth scroll; every component has its own `.css`
  file. `src/components/reactbits/` holds small GSAP/CSS-only components
  in the React Bits style (no extra runtime dependency beyond `gsap`).
- `api/` — Vercel Node serverless functions (`@vercel/node`), one per
  route: `subdomains.ts`, `probe.ts`, `ipinfo.ts`.
- `lib/` — framework-agnostic backend logic shared by the functions
  above (discovery sources, live probing, WHOIS/RDAP, caching, rate
  limiting, subdomain-takeover signatures, favicon hashing).

## Run

    npm install
    npm run dev          # Vite dev server (frontend only)
    vercel dev            # frontend + /api functions together, for local testing
    npm run build         # tsc --noEmit && vite build -> dist/

Deploying to Vercel builds `dist/` as the static site and deploys
everything under `api/` as serverless functions automatically — no
extra configuration beyond `vercel.json` (sets `maxDuration` for the
functions, since discovery/probing can take a while on large domains).

## Data sources

crt.sh, CertSpotter, urlscan.io, RapidDNS, HackerTarget, AlienVault OTX,
Anubis and a direct-DNS common-subdomain wordlist all work without keys
(the wordlist source exists because CT-log/passive-DNS coverage is thin
for some ccTLDs). Optional extra sources (set as environment variables
in the Vercel project):

    VIRUSTOTAL_API_KEY=...
    SECURITYTRAILS_API_KEY=...

## Notes

- `GET /api/subdomains?domain=example.com` returns the discovered
  hostnames, a wildcard-DNS check and the domain's registration expiry.
- `POST /api/probe` with `{ "hosts": [...] }` (max 12) resolves each
  host and reads status, IP, server headers, security headers, TLS
  certificate/protocol/cipher, CNAME/takeover signal, favicon hash and
  robots.txt/sitemap.xml presence. It refuses private, loopback and
  link-local addresses.
- `POST /api/ipinfo` with `{ "ips": [...] }` returns hosting
  provider/ASN and country per IP (via ipinfo.io, cached).
- Use live checks only on domains you own or are authorized to test.
