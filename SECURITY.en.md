# Security

[简体中文](SECURITY.md)

This document covers the **principle** behind MemeX Agent's security posture (why certain
risks don't exist by construction) and its **boundaries** (which risks remain, and who
carries them). The last sections are the measured results of a full audit, including the
problems it found and fixed — this is not a "we are secure" statement.

---

## 1. The core property: this tool cannot spend money

**It reads. It does not write.** Not "we try not to write" — the code required to write
**does not exist**.

GMGN splits its API endpoints in two:

| Class | Auth | Purpose |
|---|---|---|
| `authExist` | `X-APIKEY` only | market / token / user queries |
| `authSigned` | plus `X-Signature` (Ed25519 private-key signature) | swap / order — trading |

**This project implements only the first.** Neither client
(`gmgn_openapi.py` / `extension/core/openapi.js`) contains signing code or a private-key
field, and the settings panel offers no private-key input. Upstream's `wallet_holdings` is
a signed route, so it is **deliberately not implemented**; that data falls back to the
public endpoint.

Why this matters most: a private key is a **trade-signing credential** — whoever holds it
can place orders, cancel them, and move your assets. An analysis tool needs no write
operations, so the *ability* to sign should not exist in the codebase at all.

**Even if your API key leaks completely, the worst anyone can do is burn your read
quota — they cannot touch your funds.**

### This boundary is machine-checked, not left to good intentions

`.github/scripts/audit_privkey.py` runs in CI and scans in two tiers:

- **Tier A** strips comments *and* string literals, looking only at **executable
  identifiers** — signing calls (`sign(`, `.sign`, `signature`), private-key variables
  (`private_key`, `keypair`), crypto libraries (`nacl`, `ed25519`, `secp256k1`), mnemonics.
- **Tier B** strips comments but **keeps strings** — catching dangerous constants
  (`X-Signature`, `/v1/trade/`, `GMGN_PRIVATE_KEY`). Real signing code puts exactly these
  in string literals.

Both tiers exist because of failures observed in practice: a naive grep drowns in the
project's own "never touch private keys" comments and UI copy, while stripping all strings
misses `{'X-Signature': ...}`.

The detection rules themselves are verified with **canaries**: ten snippets planted in the
repo — nine genuinely dangerous, one a harmless `sign = '-' if v < 0 else ''` sign
variable — with the requirement that nine are caught and one is ignored.
Result: **9 true positives + 1 true negative, all correct.** A checker that cannot catch
real problems is worse than no checker, which is why this reverse verification is not
optional.

Current status: 89 files scanned, **0 hits in tier A, 0 in tier B**.

---

## 2. Where your keys go

Only two kinds of key ever enter this tool, and both are **optional**:

| Key | Used for | Stored in | Sent to |
|---|---|---|---|
| GMGN API key | official read-only endpoints | extension: `chrome.storage.local`<br>local server: `config.json` (mode 0600) | `openapi.gmgn.ai` only |
| AI provider key (optional) | intent parsing / narrative / follow-ups | same as above | only the `base_url` **you** configured |

Concrete guarantees:

- `config.json` is created with `os.open(..., 0o600)` — it does **not** rely on umask, so
  other accounts cannot read it. It is in `.gitignore`, and CI runs a secret scan across
  85+ files to block accidental commits.
- Endpoints only ever return a **masked** value (`gmgn_9••••ef40`); plaintext never leaves
  the backend.
- No key reaches the logs — `print` / `console.log` / exception concatenation were all
  audited specifically for this.
- `.cache/` holds public market data only; scanned, no key material.
- **No telemetry, no analytics, no third-party beacons.** Zero dependencies also means no
  SDK phoning home.

### AI is optional and never scores

`ai.enabled` defaults to `False`. Everything works without an AI key — all six skills are
deterministic rules. `skills.py`, `wallet_skill.py`, `chain_api.py` and `data_source.py`
**do not reference** `llm` or `ai_layer` (verified file by file). AI is used in exactly
three places: intent parsing, narrative writing, follow-up answers. **Turning AI on or off
never changes the score for a given contract.**

---

## 3. What is actively defended

### 3.1 Key exfiltration: CSRF / DNS rebinding

The local server has **no authentication** — its model assumes only you can reach the
loopback address. So the real threat is: while you browse some other site, that site
quietly POSTs to `/api/settings` and points `ai.base_url` at the attacker's server; your
next AI call ships your key there. **This is a real path, not a theoretical one.**

Three defences in `_guard()` (`server.py`):

1. **Host header check** — only `127.0.0.1` / `localhost` / `::1` are accepted, which
   blocks DNS rebinding where `evil.com` resolves to 127.0.0.1.
2. **Origin check** — cross-origin requests get 403.
3. **State changes require `Content-Type: application/json`** — an HTML form cannot send
   that content type without tripping a CORS preflight; a `Sec-Fetch-Site` check is
   layered on top.

### 3.2 SSRF

`web2.py` follows outbound links found in tweets to fetch their titles, and **tweet
content is written by anyone**. So `netguard.check_outbound()` validates:

- http/https only
- hostname blocklist (`localhost`, `metadata.google.internal`, `.local`, `.internal`)
- **DNS is resolved and every resulting IP is checked against private ranges** — checking
  the domain alone is not enough, since `attacker.com` can simply A-record to 127.0.0.1
- **every redirect hop is re-validated** — validating only the first URL is bypassed by a
  302 into the internal network

Measured against 15 bypass attempts (octal `0x7f.0.0.1`, shorthand `127.1`, decimal
`2130706433`, IPv4-mapped IPv6 `[::ffff:127.0.0.1]`, cloud metadata `169.254.169.254`):
**every dangerous form was blocked.**

### 3.3 Upstream path injection

Contract addresses come from user input and end up interpolated into upstream API paths.
`netguard` enforces shape: addresses must match `^0x[a-fA-F0-9]{40}$`, chain names
`^[a-z0-9]{2,16}$`, other segments `^[A-Za-z0-9_.:-]{1,128}$` and are then URL-encoded.
Inputs like `x?admin=1&` or `../../` never get through.

### 3.4 XSS

The panel is an extension page, so it **can read `chrome.storage`** — XSS here is not a
popup, it is key disclosure. Two layers:

- **MV3's default CSP `script-src 'self'`** blocks inline scripts *and* inline event
  handlers. That is why 13 `onclick`/`onerror` attributes in this project were converted
  to delegated listeners.
- **All external data is passed through `esc()`** before rendering, and any URL going into
  `href`/`src` additionally through `safeUrl()`.

`safeUrl()` was added by this audit — see section 5 for why. It admits only absolute
http/https URLs.

### 3.5 Path traversal

Static file serving uses `posixpath.normpath` plus an absolute-path prefix comparison
**that includes the separator** (a bare `startswith(WEB)` would also admit a sibling
`webXXX` directory). Measured against 10 traversal forms (`../`, `%2e%2e`, double
encoding, `%00` truncation, `....//`): all 404, and `config.json` is unreachable.

### 3.6 Denial of service

POST bodies are capped at 1 MB; the official API has a client-side leaky bucket
(6 req/s, configurable); X's public endpoints sit behind a gate plus a disk cache, and
foreground requests always acquire the gate non-blockingly.

---

## 4. Boundaries: risks that remain

**Stating these plainly matters more than pretending they are absent.**

1. **The local server has no authentication.** Its entire model rests on binding to
   loopback. The Host check stops browsers but **does not stop curl forging
   `Host: localhost`**. Binding to a non-loopback address (`--host 0.0.0.0`) therefore
   **refuses to start by default** and requires an explicit `MEMEX_AGENT_ALLOW_LAN=1`.
   For remote access, use SSH port forwarding instead.

2. **The extension panel accepts postMessage from its host page.** The panel iframe's
   parent is the gmgn.ai page, so any script on gmgn.ai — including an XSS there or a
   malicious ad — can make the panel **analyse an address**. It **cannot** change settings
   or read keys: the handler only accepts `memex-agent:ask` and calls `ask(query)`. The
   impact is "your panel runs an analysis you didn't ask for".

3. **DNS rebinding TOCTOU.** After `check_outbound` resolves DNS, the actual connection
   resolves again; in principle an attacker can flip the record in between. Fully closing
   this requires pinning the IP and building the connection manually, which is not done.

4. **You are trusting upstream data.** Scores come from deterministic rules, but the
   **inputs come from GMGN and X**. If upstream returns wrong or manipulated data, the
   conclusion is wrong. The tool labels which route each field came from (official API vs
   public endpoint) but cannot verify upstream honesty.

5. **A developer-mode extension is not store-reviewed.** You are running the code in this
   repository. Read `extension/` yourself — it is deliberately dependency-free, unbuilt
   and unminified so that you can.

6. **With AI enabled, analysis data goes to the provider you chose** — token details and
   skill findings included. Who receives it is entirely determined by the `base_url` you
   entered; this project neither picks nor proxies.

7. **This is not investment advice.** The output is due-diligence facts and risk signals.
   **A high score does not mean safe; a low score does not mean it will fall.**

---

## 5. What this audit found and fixed

The audit was not a formality. These five are real problems it uncovered.

### ① `esc()` does not block pseudo-protocols — clickable XSS (most severe)

A token's `socials.website` / `telegram` / `twitter` come from **on-chain metadata: the
token creator writes whatever they like**. `esc()` only HTML-escapes, so
`javascript:alert(1)` passes through untouched. A malicious token sets `website` to a
pseudo-protocol, the user analyses it and clicks "Website", and **the script executes
inside the extension panel — which can read `chrome.storage`**, i.e. your keys.

Fix: a new `safeUrl()` that admits only absolute http/https URLs (protocol-relative
`//host` is rejected too, since the panel's origin is `chrome-extension://`). All 19
`href`/`src` sinks now use it, and social links are **not rendered at all** when the URL
is invalid rather than left as a dead `href=""`. All 13 payload tests pass.

### ② A missing `Host` header bypassed the DNS-rebinding check

The original code read `if host and host not in ALLOWED_HOSTS`. An HTTP/1.0 request with
no Host header leaves `host` empty, skipping the check entirely.
Measured: `printf 'GET /api/settings HTTP/1.0\r\n\r\n' | nc 127.0.0.1 8899` **returned
200**. Fix: an empty Host is now a 403.

### ③ The dev proxy validated the host but not the scheme

`/__proxy/@/<URL>` checked that netloc was allowlisted but never checked the scheme, so
`ftp://gmgn.ai/x` passed and urllib really did issue an FTP request (confirmed by
measurement). `file://` was only blocked because its netloc happens to be empty — that is
a coincidence, not a defence. Fix: the scheme must be http or https.

### ④ `--host 0.0.0.0` had no warning and no auth

That exposes an unauthenticated endpoint — one that can rewrite `ai.base_url` — to the
whole local network. Fix: non-loopback binds **refuse to start by default**, requiring
`MEMEX_AGENT_ALLOW_LAN=1`, and still print a prominent warning once running.

### ⑤ The audit script itself produced a false "all clear"

The first version of `audit_privkey.py` resolved the repo root to `.github/scripts/`,
scanned **4 files**, and reported "✓ no signing capability anywhere".
**A false sense of security is far more dangerous than an error.**
Fix: correct root resolution, an `assert` self-check, a floor that **refuses to report a
pass if fewer than 30 files were scanned**, and canary verification of the rules
themselves (9 true positives + 1 true negative).

### ⑥ `serverOrigin` was not format-validated (defence in depth)

The local server origin becomes three "string used as a URL" positions: the target of
`fetch(origin + '/api/health')` in the service worker, the overlay iframe's `src`, and a
`window.open()` target. It can only be written from an extension context (the manifest
declares no `externally_connectable`, so web pages cannot message the extension), so it is
**not a remotely reachable surface** — but a `javascript:` value or an external domain
could still point the panel elsewhere.

Fix: a new `extension/origin-guard.js` that admits **only http on a loopback host**. That
is not conservatism but alignment with permissions — `host_permissions` grants only
`http://127.0.0.1/*` and `http://localhost/*`, so any other domain would not even have
fetch permission and would fail in a far more confusing way.

Three details worth recording:

- **Validation happens on read, not just on write.** Storage may already hold a bad value
  written by an older build; guarding only the write path leaves it in use. `getOrigin()`
  and both read sites in content.js now validate.
- **Invalid input gets a visible message instead of being silently dropped.** The original
  `if (!v) return` meant the user believed the save succeeded and then could never
  connect — the hardest kind of problem to diagnose.
- **It is a plain global script, not an ES module.** MV3 content scripts cannot `import`,
  while the service worker needs `importScripts` — sharing one rule across both
  environments leaves the global as the only route.

23 test cases pass, covering the userinfo trick `http://127.0.0.1@evil.com` and the suffix
trick `http://127.0.0.1.evil.com` (both rejected because `new URL()` parses the hostname
correctly), `javascript:` / `data:` / `file:` / `chrome-extension:` pseudo-protocols,
origins carrying a path or query, and common typos such as omitting `http://`.

### Incidental cleanup

`SafeRedirectHandler(... if False else object)` in `netguard.py` was dead code — the
expression always yields `object`, so the class is nothing at all. Leaving it there
suggests redirect protection lives inside it (it actually lives in `make_safe_opener`).
Removed.

---

## 6. Audit coverage

| Area | Method | Result |
|---|---|---|
| Private key / signing / trading | two-tier scan + 10 canaries | ✓ 0 hits; rules 9 TP / 1 TN |
| Code execution | scanned `eval` / `new Function` / `subprocess` / `os.system` / `shell=True` | ✓ none |
| Deserialisation | scanned `pickle` / `yaml.load` / `marshal` | ✓ none |
| Path traversal | 10 forms, live requests | ✓ all 404 |
| SSRF | 15 bypass attempts, measured | ✓ all dangerous forms blocked |
| Dev proxy | 7 scheme/host bypasses, measured | 1 fixed (scheme unchecked) |
| CSRF / DNS rebinding | forged Host, absent Host, cross-origin | 1 fixed (empty-Host bypass) |
| XSS | reviewed 20 `innerHTML` and 19 `href`/`src` sinks | 1 fixed (pseudo-protocol) |
| Credentials at rest | permission bits, logs, cache, CI secret scan | ✓ 0600, no leakage |
| Extension surface | manifest, item by item | ✓ no `externally_connectable`, scoped to gmgn.ai |
| Message channels | origin checks on all three entry points | ✓ all checked; one impact noted as a boundary |
| Local server origin | 23 cases (pseudo-protocols / host tricks / typos) | 1 fixed (both directions + visible error) |

## Reporting

Please contact the repository owner directly rather than opening a public issue.
