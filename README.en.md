# MemeX Agent · On-chain Analysis for BSC

[简体中文](README.md) ｜ **English**

A conversational on-chain analysis agent for BSC memecoins. It reads public
on-chain data plus X's public timelines and scores a token across six skills.
**Zero dependencies** — no `npm install`, no `pip install`, no third-party libraries
of any kind.

Two ways to run it, functionally identical:

| Form | How to start | Requires |
|---|---|---|
| **Chrome extension** (recommended) | `chrome://extensions/` → load `extension/` ([step-by-step guide](INSTALL.md)) | nothing, works out of the box |
| Local server + web UI | `python3 server.py` → http://127.0.0.1:8899 | Python 3.9+ stdlib |

The extension is **fully standalone**: the entire backend was ported to plain JS
(`extension/core/`), so you don't need Python and you don't need a local server
running. Both implementations were verified score-for-score — the same contract
produces identical skill scores and identical signal counts. See
[Plain-JS port](#plain-js-port) below.

**No AI is called by default.** All six skills are deterministic rules
(`skills.py` / `skills.js`) — not a single LLM request. That's what makes it free to run
and reproducible: the same data always yields the same score. Hooks for an AI layer are
already in place if you want them; see [AI hooks](#ai-hooks-optional-off-by-default).

> Note: **"calls no AI" is not the same as "works offline."** Scoring needs no network,
> but on-chain data and X timelines are fetched live, so it does need internet access to run.

<p align="center">
  <img src="docs/home-dark-en.png" width="49%" alt="Home · dark">
  <img src="docs/home-light-en.png" width="49%" alt="Home · light">
</p>
<p align="center"><sub>Home screen — dark is the default, light is a complete second palette (not an inversion)</sub></p>

<p align="center"><img src="docs/analysis-dark-en.png" width="86%" alt="A full analysis"></p>
<p align="center"><sub>A run in progress: the reasoning chain lands line by line and cards stagger in — holder structure, price action, X narrative</sub></p>


---

## Download and install

Three steps, and you install nothing along the way — no Node, no npm, no Python.

### Step 1 · Get the code

The repository is currently **private**, so it depends which case you are in:

| Your situation | How to get it |
|---|---|
| **I'm the author / already a collaborator** | Open the repo → green `Code` button → **Download ZIP**; or `git clone git@github.com:Edwardchennnn/MemeX-Agent.git` |
| **Somebody sent me a zip** | Use it as-is, skip to step 2 |
| **I have no access** | Ask the author for access or for a zip — a private repo is a 404 to anyone else, there is no way around it |

Unzip it and check that there is an `extension/` folder inside before continuing.

### Step 2 · Load it into Chrome

```
1. Type  chrome://extensions/  in the address bar and hit Enter
2. Turn on "Developer mode" (top right)
3. Click "Load unpacked" (top left)
4. Select the extension/ folder you just unzipped   ← the folder itself, not a file inside it
5. "MemeX Agent" appears in the list at version 1.2.6 — that's it
```

Edge and Brave work the same way, at `edge://extensions/` and `brave://extensions/`.

> This is an unpacked developer load, not a Web Store install — so **do not delete or
> rename the folder** afterwards. Chrome reads it from that exact path on every launch.
> Put it somewhere permanent, e.g. `~/Documents/MemeX-Agent/`.

### Step 3 · Use it

Open any page on [gmgn.ai](https://gmgn.ai). A floating bubble appears in the
bottom-right corner; click it to open the analysis panel. Drop in a contract address,
a wallet address, a `$SYMBOL`, or an X handle.

**That's all it takes — no sign-up, no API key, no payment.**

### Do I need the local server?

No. The extension is standalone; the whole backend is already ported to plain JS.
You only need `python3 server.py` if you want to:

- use it as **an ordinary web page** instead of an extension, at http://127.0.0.1:8899
- modify the Python side for your own development

If you do: Python 3.9+ stdlib is enough — there is nothing to `pip install`.

```bash
python3 server.py
```

### Upgrading

Download again over the same folder, then hit the **reload (↻)** icon on the MemeX Agent
card at `chrome://extensions/`. Without that the browser may keep serving cached files —
the version bump (1.2.6) exists to invalidate that cache, but the extension itself still
needs one manual reload.

### It won't install

| What you see | Why |
|---|---|
| "Load unpacked" is greyed out | Developer mode is off |
| `Manifest file is missing or unreadable` | Wrong folder — pick `extension/`, which must contain `manifest.json` directly |
| Installed, but no bubble on gmgn.ai | Reload the gmgn.ai tab; the extension only injects into pages loaded after it |
| Panel opens but spins forever | Check your connection — it fetches on-chain data live |

For an illustrated walkthrough see [INSTALL.md](INSTALL.md).

---

## What it does

Drop any of these into the chat box:

| Input | Behaviour |
|---|---|
| `0x…` (contract) | Runs all six skills, returns a composite score plus a call |
| `0x…` (wallet) | Auto-detected; returns a **wallet profile**: P&L, trading style, risk score |
| `0x… did the early buyers dump` | Runs only the early-buyers skill (keyword routing) |
| `$SYMBOL` | Symbol match against the trending board |
| `@handle` / an x.com link | Account narrative profile plus tokens it mentioned |
| `trending` / `1h board` | Board plus automatic risk tagging; click a row to expand |
| `new on Alpha` | BSC tokens listed on Binance Alpha in the last 72h (window adjustable) |
| `smart money board` | BSC's most profitable wallets over the last 7 days |

The keyword routing table lives in `INTENT_KEYWORDS` (`agent.py` / `agent.js`) —
add your own terms there.

---

## Chrome extension (floating panel)

`extension/` is an MV3 extension: it summons a **draggable, resizable,
maximisable** analysis panel on top of gmgn.ai, analysing whichever token you're
currently looking at. **Standalone — no local server needed.**

```
chrome://extensions/ → Developer mode → Load unpacked → pick extension/
```

| Action | Effect |
|---|---|
| Click the icon / `Alt+G` | Toggle the panel |
| Open it on a token page | **Picks up the CA from the page and analyses immediately** |
| Switch tokens in-page | The panel follows |
| Right-click a selection | "Analyse with MemeX Agent" — extracts the CA for you |
| Drag / double-click the title bar | Move / maximise |
| Drag the left, bottom, or bottom-left edge | Resize (min 380×320) |
| `─` | Collapse into a 46px bubble |
| `↗` | Open the full version in a new tab |
| On a non-gmgn page | Falls back to Chrome's side panel |

Position, size, KOL list and AI config all persist in `chrome.storage.local`.

**Architecture:**

```
Panel shell (content.js + Shadow DOM)
    └── <iframe src="chrome-extension://…/panel.html?embed=1&q=0x…">
            ├── bridge.js   swaps EventSource / fetch for local implementations
            ├── core/*.js   data layer + six skills + agent orchestration (plain JS)
            └── ui/*        the same UI code as the web version, unchanged
```

Three lessons learned the hard way are documented in `extension/README.md`:
Shadow DOM isolation (gmgn's global styles are aggressive), setting
`pointer-events:none` on the iframe while dragging (otherwise the pointer gets
swallowed and the mouse "slips"), and injecting via `chrome.scripting` when the
content script isn't there yet.

**To go back to the local server:** enter `http://127.0.0.1:8899` on the
"local server unreachable" screen and save. The old path is preserved as-is.

### Permissions

Running standalone means talking to these hosts directly, so Chrome will ask for
"read your data on these websites" at install time:

| Host | Used for |
|---|---|
| `gmgn.ai` | Market data, holder structure, early buyers, candles |
| `www.binance.com` | Binance Alpha's public listing roster |
| `syndication.twitter.com` | X's public timeline embed endpoint |
| `cdn.syndication.twimg.com` | Hydrating individual tweets |
| `search.brave.com` / `www.bing.com` / `duckduckgo.com` | Searching the web for CA and token-name discussion |
| `127.0.0.1` / `localhost` | The optional local-server mode |

Every one is a **read-only public endpoint**; none requires a logged-in session.
The AI layer is optional — your key lives in `chrome.storage.local` and is only
ever sent to the `base_url` you configured yourself.

---

## Plain-JS port

For the extension to run standalone, the whole Python backend had to move into
the browser. `extension/core/` is nine zero-dependency ES modules, each written
against its Python counterpart:

| JS | Ported from | Lines |
|---|---|---|
| `util.js` / `guard.js` / `store.js` | helpers / input validation / `chrome.storage` persistence | — |
| `chain.js` | `chain_api.py` | 10 endpoints |
| `alpha.js` | `binance_alpha.py` | — |
| `skills.js` | `skills.py` | 1331 |
| `xsocial.js` | `x_social.py` | 919 |
| `xsearch.js` | `x_search.py` | 486 |
| `web2.js` | `web2.py` | 200 |
| `agent.js` | `agent.py` | 1054 |

**The rendering layer is untouched.** `web/app.js` was written against
server.py's HTTP/SSE interface — 1365 lines holding 16 card renderers, a canvas
candlestick chart, the bilingual layer and the theming. Rather than rewrite it,
two browser APIs are swapped out underneath it:

```js
window.EventSource = url => url.includes('/api/agent')
  ? new LocalEventSource(url)      // driven by the agent.run() async generator
  : new NativeES(url);
window.fetch = (input, init) =>
  ROUTES[pathname] ? ROUTES[pathname](params, init) : nativeFetch(input, init);
```

The event names (`meta` / `step` / `card` / `text` / `debug` / `done`) and the
JSON shapes are identical to the SSE stream, so not one line of UI code changed.

**Parity check.** Same contract, both implementations:

```
              Python    JS
ca_audit         72     72
early_buyers     73     73
smart_money      52     52
kline            27     27
x_narrative      21     21
catalyst         96     96
composite        67     67      signal counts 9/4/9/3/4 also identical
```

End to end: 22 steps, 9 cards, 2.0 seconds.

The threading model was the bulk of the work: Python uses `ThreadPoolExecutor`
and `threading.Lock`, JS uses `Promise.all` on a single-threaded event loop, and
the on-disk `.cache/` becomes `chrome.storage.local`. But the **behavioural
contract is identical to the character** — TTLs, the 24h mention window,
token-bucket parameters, priority yielding and adaptive backoff were all carried
over verbatim.

---

## GMGN official OpenAPI (optional)

By default everything runs on **public read-only endpoints** — works out of the box,
no key of any kind. Supply a GMGN official OpenAPI key and the main data paths switch
to the formal interface: more stable, and it returns fields the public endpoints don't.

Settings → **Data source**. The local-server mode also accepts `GMGN_API_KEY` as an
environment variable.

### ⚠️ API key only — never a private key

> For the full principle and boundaries see **[SECURITY.en.md](SECURITY.en.md)** — it
> includes the results of a measured audit that found and fixed 5 real issues, one of
> them a clickable XSS.

Upstream splits its endpoints in two:

| Type | Auth | Used for |
|---|---|---|
| `authExist` | `X-APIKEY` | market / token / user queries |
| `authSigned` | plus `X-Signature` (Ed25519 private-key signature) | swap / order — trading |

**Only the first is implemented.** Both clients contain zero signing code and no
private-key field, and the settings panel offers no private-key input — verified by
scanning the code with comments stripped.

The reason: a private key is a **trading credential**. Whoever holds it can place and
cancel orders on your behalf. An analysis tool needs no write operations at all, so the
*ability* to sign should not exist in the first place. Even if your API key leaks, the
worst outcome is somebody burning your read quota — **they cannot touch your funds.**

Upstream's `wallet_holdings` is a signed route, so it is **deliberately not implemented**;
that data falls back to the public endpoint.

### Connect once, stay connected

A saved key **keeps working** — there is nothing to reconnect on the next visit:

| Stored in | Where |
|---|---|
| Chrome extension | `chrome.storage.local`, tied to the browser profile |
| Local server | `config.json` (mode 0600, gitignored) |

Settings shows a binding row — "**Connected** · `gmgn_9••••ef40` · connected Aug 17 ·
last checked today 11:06 ✓ · 3 linked wallets" — with a Disconnect button next to it.
That row **issues no requests**; it reads the locally stored record, so opening settings
never burns your quota.

Three conventions:

- A blank input means **no change**; only an explicit clear disconnects. Flipping toggles
  or editing AI settings can never wipe the key by accident.
- Saving a different key invalidates the previous verification result (otherwise it would
  claim "verified ✓" about a key that is no longer in use).
- A successful check stores the **wallet count as a number**, not the sentence
  "3 linked wallets" — store the sentence and it cannot be translated when the interface
  switches language.

One easy-to-miss trap: injecting the key into the client at startup is asynchronous, and
**starting an analysis before it finishes silently routes the first run to the public
endpoints** — which looks exactly like "I connected it but it did nothing". The analysis
entry point therefore awaits that promise first.

### What routes where

| Data | With a key | Notes |
|---|---|---|
| Token info / security / holders / candles / trending | official | |
| Wallet profile | official | **The main reason to supply a key** — win rate, holding period and the P&L histogram all come back as 0 from the public endpoint |
| Risk stats (rat traders / bundlers / snipers) | public | no official equivalent |
| Early buyers | public | Upstream has `token_top_traders`, but that means "top traders" — we need the state machine of the *earliest* buyers. **Different semantics, not a drop-in replacement** |
| Trade feed | public | no official equivalent |

The settings panel lists, per endpoint, where the last analysis actually got its data and
why it fell back — the only place you can tell whether supplying a key changed anything.

### Shape validation: why a key may still route to the public endpoint

Field names were checked against the Response Fields sections in upstream's own
`gmgn-skills` package (which opens with "Do NOT guess field names"). Even so every
adapter validates: it checks that the fields the skill actually reads are present, and
**falls back to the public endpoint when they aren't**.

Because the skill layer reads by field name, a wrong mapping **doesn't raise — it
silently produces a wrong score**, which is far more dangerous than an outright failure.
Better the old path than data of unverified shape feeding a score.

Four differences are absorbed. Three come from the docs: candle `time` is in
**milliseconds** (without conversion, token age computes as fifty thousand years), candle
`volume` is in **USD** while `amount` is a token count (upstream's own docs warn the
naming is counterintuitive), and `wallet_stats` calls them `buy_count`/`sell_count` where
the public endpoint says `buy`/`sell`.

The fourth is undocumented and only turned up in testing: **`/v1/market/rank` wraps its
payload in a second identical envelope** — `{"data": {"code": 0, "message": "success",
"data": {"rank": [...]}}}`. Without unwrapping that layer, shape validation on the
trending board always fails, so a key would never take effect there.

### Rate limiting (measured, and it contradicts the docs)

Upstream documents a **leaky bucket**: `rate=20` / `capacity=20` with a per-route weight
(`token_top_holders` weight 5, `token/info` weight 1). **Verified against a real key, the
docs turned out to be wrong on three counts:**

| | Documented | Measured |
|---|---|---|
| Sustainable rate | ~4 req/s for weight-5 routes | a handful of back-to-back calls is enough to get banned; nowhere near it |
| `x-ratelimit-reset` header | present | **absent on 200 responses**; only 429s carry it, and a 429 body also carries `reset_at` |
| Consequence of exceeding | wait out the reset | repeated violations trigger `RATE_LIMIT_BANNED` — an **account-level rolling ban** that keeps extending for as long as you keep sending requests |

So the implementation follows the measurements, not the docs:

- The client paces itself at **6 req/s** (`GMGN_OPENAPI_RATE` to override) — slow beats banned.
- An ordinary 429 cools down **only that route**; every other endpoint keeps using the
  official API. An earlier version blocked all routes for 30s, so one weight-5 route
  hitting a limit dragged all nine endpoints down to the public fallback.
- `RATE_LIMIT_BANNED` is recognised, cools **every** route, and is **never retried** —
  retrying only extends the ban.
- Recovery time is read from the header and the body, header first; only if neither is
  present does it back off 3 seconds.

Analysis still **completes normally** while banned — it just sources from the public
endpoints, and every row in "where each field came from" states why.

---

## AI hooks (optional, off by default)

Sidebar gear → **Settings → AI**, paste a key. Environment variables
(`ANTHROPIC_API_KEY` / `OPENAI_API_KEY`) also work and take precedence over
whatever is in the panel.

Two backend types, both over stdlib `urllib` with **no SDK**:

| Type | Notes |
|---|---|
| `anthropic` | Claude Messages API |
| `openai` | Any OpenAI-compatible `/chat/completions` — OpenAI, DeepSeek, Kimi, OpenRouter, vLLM, local Ollama; just change `base_url` |

### Three hook points, independently switchable

| Switch | What it does |
|---|---|
| `use_for_intent` | **Intent parsing** — ask in free-form language; the model decides which skills to run and extracts the CA. Rule routing goes first, and the model is only consulted when rules return `unknown`, so anything the rules catch costs zero tokens |
| `use_for_narrative` | **Writing the verdict** — the model consumes the structured skill output and **connects the causality** ("the early buyers are out but no smart money came in, so the float turned over without new capital picking it up"), streamed, replacing the templated prose |
| `use_for_chat` | **Follow-ups** — after an analysis, ask "why that score" or "who exactly is selling", answered from the previous run's data |

### One hard rule: AI never scores

Scores, signals and verdicts are **always** produced by the deterministic rules
in `skills.py` / `skills.js`. The model may quote them; it may not modify or
recompute them. So the same contract scores identically whether AI is on or off.
That's deliberate — a verdict has to be reproducible or it can't be used to make
a decision.

The constraint is written into the prompt too, alongside "invent no numbers, the
data is all in the JSON you were given, and if it isn't there don't write it".

Any hook failing — timeout, error, malformed response — **silently falls back to
the rule engine** rather than taking down the whole analysis. The settings panel
has a "test connection" button that surfaces the provider's real error.

### Where config lives

`config.json` (already in `.gitignore`) for the Python version,
`chrome.storage.local` for the extension. Keys handed back to the frontend are
always masked as `sk-abc••••••••wxyz`; an empty string means "leave unchanged",
and only an explicit null clears it. Copy `config.example.json` to get started.

---

## Wallet profile

Pasting a wallet address (auto-detected) runs a separate profiling pass that
produces a **score, trading-style tags, and per-item explainable signals**.

Style is a combination of three dimensions, produced independently of the score:

| Dimension | Values | Derived from |
|---|---|---|
| Holding period | sniper · scalp · intraday · swing · position | `avg_holding_period` |
| **Profit shape** | **lottery · grinder · scattershot** | the P&L distribution histogram |
| Turnover | one-way · balanced · high-frequency | buy/sell count ratio |

**Profit shape determines how the win rate should be read.** A lottery-shaped
trader lives off a few large multiples, so a 32% win rate is normal and costs
nothing; a grinder at 32% is a genuine problem and loses 10 points. Judging every
wallet by win rate alone would penalise an entire legitimate style of degen trading.

What it flags: wash trading (−22), sandwich bots (−25), **single-day windfall**
(one day accounts for ≥70% of the period's profit, −10), one-way flow (−6),
and having launched multiple tokens (−8).

A real example: one wallet showed a very attractive **+128% over 7 days**, but
also tripped both "wash trading" and "73% of profit came from a single day" —
final score **40**.

`gmgn` / `fomo` / `axiom` / `padre` are **trading-terminal** tags. They are
displayed but **never scored** — where you place an order says nothing about how
good you are. Distribution in the index: GMGN 310 · Fomo 101 · Axiom 22 · Padre 1.

⚠️ **Two tiers.** Addresses present in the profit leaderboard index (~350 of them)
get `full` with the complete period dataset; anything else gets `lite` with
lifetime figures only, and the output says so explicitly. This is an upstream
limit: the single-wallet endpoint `wallet_stat` returns **zero** for every
period-scoped field on **every** address tested (it most likely requires a
logged-in session), and only leaderboard rows carry the period data — 100 rows
per call at most.

Note that upstream has **no per-platform leaderboard**: `tag=fomo`, `tag=axiom`,
`tag=gmgn` and even a nonsense tag all return exactly the same rows as `tag=all`
(the parameter is silently ignored), and `orderby` is ignored too. Platforms are
therefore identified from each address's own `tags`, not by pulling a dedicated board.

> This logic is also packaged standalone under
> [`packages/holder-chips-skill/`](packages/holder-chips-skill/) — zero
> dependencies, runnable on its own, and it also covers the token-side chip analysis.

---

## The six skills

Full detail in [SKILLS.md](SKILLS.md). Summary:

| Skill | Weight | Looks at |
|---|---|---|
| Contract audit | 34% | Honeypot / buy-sell tax / open source / renounced / LP / top-10 concentration / dev holdings and rug history / Twitter renames / bundling / snipers / rat wallets |
| Smart-money structure | 22% | Smart money · renowned · bluechip holders vs bots · bundlers · snipers · fresh wallets; Top-100 P&L distribution and net flow |
| Early buyers | 19% | The first 70 buyers tracked one by one: exited / added / transferred out / still holding, with identity tags layered on |
| Price action | 15% | EMA crosses · regression slope · ATR · volume-price divergence · range drawdown · pattern classification |
| X narrative | 10% | Origin tweet + project timeline + **degen KOL pool** + **web-wide CA search** + **Web2 narrative sources** |
| Binance Alpha catalyst | adjustment | Listed or not, when, official HOT / spot listing / delisted — stays out of the weighted average and is applied afterwards as a capped −30…+16 |

Honeypot is an absolute veto: when `ca_audit` scores 0, the composite is forced
below 8.

---

## Architecture

```
server.py       HTTP + SSE, static files and /api/* (stdlib ThreadingHTTPServer)
agent.py        Intent routing + orchestration, yields (event, payload) into SSE
skills.py       Six pure-function skills + weighted synthesis, all explainable rules
chain_api.py    Public market-data client (TTL in-memory cache)
gmgn_openapi.py GMGN official OpenAPI client — **read-only, zero signing code**
data_source.py  Source router: official with a key, public otherwise; validates shape
binance_alpha.py  Binance Alpha roster (the authoritative catalyst source, unthrottled)
config.py       Local config incl. the AI layer; env vars take precedence
llm.py          LLM client, zero deps, Anthropic + any OpenAI-compatible backend
ai_layer.py     AI hooks: intent / narrative / follow-up, all degradable
x_social.py     X public timelines + degen KOL pool (disk cache, token bucket, warmer thread)
x_search.py     Web-wide CA discussion: engines find tweet IDs → official endpoint hydrates them
web2.py         Web2 narrative sources: outbound links → platform classification → follow and title
web/            Vanilla frontend: index.html / styles.css / app.js / chart.js
extension/      Chrome MV3 extension, standalone
  ├ manifest.json   MV3 manifest (host_permissions above)
  ├ content.js      Panel shell (Shadow DOM + drag/resize + float/fullscreen toggle)
  ├ panel.html      The panel page; panel.js boots it (MV3 forbids inline scripts)
  ├ bridge.js       Swaps EventSource / fetch for local implementations
  ├ core/*.js       Plain-JS backend: data layer + six skills + agent orchestration
  └ ui/*            UI code copied from web/ (app/styles/chart/i18n/fonts)
kol_list.json   Manual KOL list, editable from the UI
config.json     Local config (holds the API key, gitignored)
.cache/         X timelines, search results, the wallet-derived KOL pool, discovered accounts
```

Data flow: `browser --SSE--> agent.run() --concurrent--> 8 market endpoints + X cache --> skills --> cards`

A full contract analysis takes about 1.5 seconds (eight endpoints fetched
concurrently); the X portion reads from cache and never blocks.

### Endpoints used

| Purpose | Endpoint |
|---|---|
| Trending board | `defi/quotation/v1/rank/bsc/swaps/{tf}` |
| Smart-money wallet board | `defi/quotation/v1/rank/bsc/wallets/{period}` |
| Token info | `POST api/v1/mutil_window_token_info` |
| Risk stats | `api/v1/token_stat/bsc/{ca}` |
| Holder composition | `vas/api/v1/token_holder_stat/bsc/{ca}` |
| Early buyers | `defi/quotation/v1/tokens/top_buyers/bsc/{ca}` |
| Large holders | `vas/api/v1/token_holders/bsc/{ca}` |
| Candles | `api/v1/token_mcap_candles` / `api/v1/token_candles` |
| Trade feed | `vas/api/mul-region/token_trades_v2/bsc/{ca}` |
| Wallet profile | `api/v1/wallet_stat/bsc/{addr}/{period}` |
| KOL pool source | `defi/quotation/v1/rank/bsc/wallets/{period}?tag=kol\|renowned\|smart_degen` |

All of them are unauthenticated public endpoints (verified in practice). If
upstream changes an interface, `chain_api.py` / `chain.js` are the only two files
to touch — no other layer talks to the network.

---

## Interface

Dark is the default — reading numbers in a dim room is the primary scenario —
but there is **a complete light theme**, not an inversion. Toggle at the top
right; it follows the system preference and remembers your choice in
`localStorage`. The extension shell tracks the iframe's theme over `postMessage`,
so you never get a light shell around a dark panel.

The design draws on Mobbin's craft: hairline borders, no shadows by default,
a slight lift only on hover, pill-shaped segmented controls, small labels on a
consistent tracking, and **a disciplined spacing rhythm** (`--s1`…`--s7`).
It deliberately does not copy Mobbin's light gallery look — this is a trading
tool, and dark stays the home turf.

Green-up / red-down are semantic colours tuned per theme: `#4FBE87 / #E5605F` in
dark, deepened to `#12855A / #C0392F` in light so they stay readable on white
without glaring. The chart's grid, axis labels and crosshair all read from CSS
variables, so switching themes repaints correctly.

Interaction is organised like a chat agent: the reasoning chain lands line by
line → cards stagger in → the verdict types itself out.

- `⌘K` focuses the top search box
- Top-right icon toggles light/dark; `EN`/`中` toggles language
- Gear at the bottom of the sidebar = KOL watchlist
- Right dock: live market view for the current token (with candles) / social feed
- Click any row on a board to expand the full analysis for that token

Chinese and English use different type stacks, both bundled locally (no CDN):
Inter Variable for Latin, and the platform's native Chinese faces
(PingFang / HarmonyOS Sans / Source Han Sans) with tuned tracking and line height.

---

## The catalyst: is it on Binance Alpha

Getting listed on Binance Alpha is the single biggest catalyst for a BSC meme.
Previously the only way to know was guessing from tweets saying "it's on Alpha" —
late and unreliable. In fact Binance publishes a **complete public Alpha token
list**:

```
GET binance.com/bapi/defi/v1/public/wallet-direct/buw/wallet/cex/alpha/all/token/list
```

No auth, and **ten consecutive calls all returned 200 in testing (no rate limit)**.
One call returns 660+ tokens (488 of them BSC), each row carrying
`contractAddress` and `listingTime` (ms epoch) — meaning **whether and when it
listed is knowable exactly, not guessed**.

It also hands over a pile of Binance-side fields: `hotTag` (the official hot
marker), `score`, `mulPoint` (points multiplier), `listingCex` (already on spot?),
`onlineTge` / `onlineAirdrop`, and most importantly the delisting trio
`offline` / `offsell` / `fullyDelisted` — those are hard risk signals.

**Why it isn't in the weighted average:** the vast majority of tokens aren't on
Alpha, and counting that as a "neutral 50" would only dilute the skills that
actually discriminate. So it emits a `composite_adj` applied after weighting:

| Situation | Composite adjustment |
|---|---|
| Listed within 2 hours | **+14** |
| Within 24 hours | +11 |
| Within 72 hours | +7 |
| Within 7 days | +3 |
| Older (already priced in) | +1 |
| Already on Binance spot | additional +3 |
| **Delisted / suspended from Alpha** | **−30**, and the composite is forced below 20 |

In practice, one token was caught 13 minutes after its Alpha listing, taking the
composite from 55 → 75, with the verdict's first line reading
"⚡ Catalyst: listed on Binance Alpha 13 minutes ago, with the official HOT flag".

The trending board also gains an Alpha column, and tokens on Alpha get one extra
search query — `site:x.com "name" (Alpha OR 币安 OR Binance)` — because the
listing itself is the hottest thing being discussed.

---

## How the X side works

This deserves its own section, because getting X data without an API key is where
the traps are. Three streams merge.

### Three hard rules

The constraints come first, because they determine whether the data is
trustworthy at all:

1. **Only mentions inside a 24-hour window score** (`MEMEX_AGENT_MENTION_WINDOW`
   is adjustable). Anything older goes into a collapsed "historical mentions"
   area, explicitly greyed out and excluded from scoring. A token once scored as
   "has heat" off a 312-day-old tweet; that can't happen now.
2. **Only hard evidence scores**: the full CA in the body, or a `$cashtag`.
   A bare name plus context words only appears in a "possibly related" area and
   never reaches the score — token names like `utility`, `人生`, `老子` collide
   far too easily and would inflate the number.
3. **Upstream's own shill and plaza mention counts are not trusted**
   (`square_mentions`, `degen_call_count`, `signal_count` are never read). Those
   are second-hand conclusions; every mention is verified against the original
   tweet on X.

Word boundaries matter for Chinese. `牛来` is a real token name, but `乳牛来说`,
`bonk牛来了` and `公牛来了` all contain it as a substring and none of them are
about the token. Chinese has no spaces, so a plain substring test collects all
three — this was a real defect found in both implementations and fixed in both.
The rule now requires **at least one side of the match to be a non-alphanumeric
character** (punctuation, `$`, `#`, or a string boundary).

### ① The KOL list: seeded, then self-growing

The **seed** comes from the on-chain profit leaderboard
`rank/bsc/wallets/{period}?tag=kol|renowned|smart_degen` — each wallet carries the
X account bound to it, making these **degen traders verified profitable on-chain**.
About 200 of them, sorted by realised profit, refreshed every 6 hours.

But a fixed list isn't enough. **Self-growth:** any account that discussed a token
with hard evidence (CA or `$cashtag`) in the web search gets recorded, ranked by
"how many distinct tokens has it discussed" — an account that talks about many is
more likely a genuine degen account than a one-off shill.

The final watchlist = manual list (`kol_list.json`) → auto-discovered → on-chain
profit pool, in that priority, filled up to `MEMEX_AGENT_KOL_WARM` (default 140).
Auto-discovered ranks above the pool because those people were caught
**actually discussing specific tokens**, which tracks the present better than
"made money historically".

### ② Web-wide discussion — the main path

X's public embed endpoints have no search interface (`timeline-search` 404s), so:

```
search engine (CA + name + $cashtag) → extract x.com/{handle}/status/{id}
→ hydrate via the official cdn.syndication.twimg.com/tweet-result
→ strict second-pass verification → rank by engagement (♥ + ↻×2 + 💬), take top N
```

**The keywords must cover the token name, not just the CA.** Take `牛来`: its
narrative is a same-named Chinese animated film that grossed ¥150k over 9 days
with 236 viewers, picked up by Japanese media and Zhihu and carried onto X, with
single tweets hitting 4074 / 3114 / 439 engagement — **and not one of those tweets
contains the contract address.** Searching only the CA finds two low-engagement
posts and misses the entire narrative.

The queries (all exact-phrase):

```
site:x.com "0xbeea1d61…"                contract address
"0xbeea1d61…"                           contract address (any site)
site:x.com "$牛来"                       cashtag
site:x.com "牛来"                        token name
site:x.com "牛来" (BNB OR BSC OR CA)      token name + on-chain context
```

Upstream's `twitter_username` field is sometimes an X search link
(`x.com/search?q=%24%E7%89%9B%E6%9D%A5`) — that's effectively upstream telling you
what to search for, so it's used as a query directly.

**Engine roles** (established empirically):

| Engine | Role | Characteristics |
|---|---|---|
| Brave | primary | Best index of Chinese X content; `牛来` returns 13 results. 429s after 2–3 consecutive calls, so it runs behind a slow gate and gets exactly one query inline |
| Bing RSS | fallback | `format=rss`, unwrapped URLs, no challenge page, effectively unthrottled; but barely indexes Chinese X, so it's mainly useful on alphanumeric strings like a CA |
| DuckDuckGo | background | Decent coverage but extremely script-sensitive — returns a 202 challenge page under any density, so it only runs on the slow queue at 90s per query |

Each query string is cached independently: 6 hours when it returned results,
**only 20 minutes on zero results** (otherwise one empty response locks you out
for half a day).

**Search results are verified more loosely than timeline scans** — the query
string itself has already pinned the keywords. A name match in a timeline scan is
something you *bumped into* (noisy, treated as a suspicion only); a name match in
search results is something you *went looking for*, so it scores once any one of
"has an on-chain context word / engagement ≥20 / author is on the KOL list" also
holds.

### How recency is presented

The 24h window governs **scoring**, not display. When a narrative peaked 48 hours
ago, the peak doesn't score — but a separate line appears: "narrative peaked 48
hours ago (4,074 engagement on a single tweet, @xxx)", with the historical
discussion ranked by engagement and collapsed below, expanded by default when the
window itself is empty. "The heat has passed" and "it was never hot" are two
different things and must not be conflated.

### ③ Web2 narrative sources

Many Chinese memes on BSC **got hot on Web2 first** and were then carried
on-chain. The trace hides in the outbound links of tweets
(`entities.urls[].expanded_url`): pull out the non-X links, classify by domain
(Xiaohongshu / Weibo / Douyin / Bilibili / news…), drop market-tool links, follow
the shortener and take the final URL and title. One token's origin tweet carried
an `xhslink.cn` short link that expanded into the viral Xiaohongshu post behind it.

---

## The early-buyers block chart

The most directly readable of the six skills: it lays out the **current state of the first
70 buyers** as 70 cells, so you can see at a glance how much sell pressure is left.

<p align="center"><img src="docs/early-buyers-en.gif" width="86%" alt="Early-buyers block chart animation"></p>
<p align="center"><sub>Cells light up one by one, then the score and metrics land. Real data (NIULAI / BSC), not a mockup</sub></p>

<p align="center"><img src="docs/early-buyers-en.png" width="86%" alt="Early-buyers block chart"></p>
<p align="center"><sub>Static version: colour is status, a green outline means smart money / KOL, a red dot in the corner means sniper / bot</sub></p>

How to read it:

| Element | Meaning |
|---|---|
| Dark grey cell | exited — that sell pressure is already gone |
| Yellow cell | sold part of the position |
| Red cell | untouched — **hasn't sold, still hanging overhead** |
| Green cell | added to the position |
| Purple cell | transferred out (often a wallet change, not necessarily an exit) |
| Green outline | smart money / KOL got in early |
| Red corner dot | sniper / bot |

In the run above, 65 of 70 have exited, 5 sold part, and **not one is untouched** — early
buyers hold only 0.53% of supply, which is why this skill scores 73 with the verdict
"early buyers gone — sell pressure cleared". The inverse — a field of red cells plus early
buyers still holding >15% — costs 30 points and gets flagged as an overhang.

> This skill reads the **current** state, not how much they originally bought. Who bought
> doesn't matter; **who hasn't sold yet** is the sell pressure.

Both assets come from the progress-driven page in `tools/demoanim/` plus
`tools/make_gif.py`. Both scripts are in the repo — swap in a different dataset and the
images regenerate. See "How the demo assets are produced" below.

---

## Single-file demo (GMGN skillmarket-demos)

A **single-file, front-end-only** demo page was built for
[GMGNAI/skillmarket-demos](https://github.com/GMGNAI/skillmarket-demos): the visitor
supplies their own GMGN API key and the page calls the official OpenAPI directly — no
backend at all.

Why that works: `openapi.gmgn.ai` returns `Access-Control-Allow-Origin: *` and permits the
`X-APIKEY` header. The public `gmgn.ai` endpoint, by contrast, sends **no CORS headers** —
a browser cannot reach it, **not even from localhost** (the extension gets through because
`host_permissions` exempts it from the same-origin policy; an ordinary page has no such
privilege). So the demo can only use the official route, which is why `source.js` gained
`setOfficialOnly()`.

The cost, stated plainly: fields with no official endpoint (risk stats / trade feed /
early buyers / X narrative) are unavailable on the demo page and are reported as missing.
For all six skills, use the extension or the local server.

### Two build scripts

| Script | What it does |
|---|---|
| `tools/bundle_demo.py` | bundles the 15 ES modules in `extension/core/` into one classic script |
| `tools/build_demo_page.py` | assembles the single file: inlines stylesheet / dictionary / chart code / modules / primary font |

It has to be a **genuinely single file** — that repo's pre-commit hook syncs only
`<demo>/static/index.html`, sibling files under `static/` never reach `docs/`, and any
external reference would 404 in production.

The bundler **covers only the import/export forms this project actually uses**
(`import * as X` / `import {a,b}`; `export const/let/class/function/async function/async
function*`) and **exits with an error** on anything unrecognised rather than quietly
emitting a broken bundle — a silently wrong bundle is the hardest kind to debug.

Verification is not "it ran" but a per-module comparison against the real ES modules:
**export names 15/15 identical, function bodies byte-identical 153/153**.

```bash
python3 tools/build_demo_page.py /path/to/index.html
```

---

### How the demo assets are produced

Three scripts in `tools/` generate the imagery, all pure stdlib:

| Script | What it does |
|---|---|
| `tools/demoanim/anim.html` | the block-chart animation page — **renders one deterministic frame per `?p=0..1`** |
| `tools/make_gif.py` | a sequence of PNGs → animated GIF |
| `tools/build_demo_page.py` | bundles the web UI into a single file (for skillmarket-demos) |

Two deliberate choices:

**The animation is progress-driven, not CSS-timeline-driven.** Frames are captured with
headless Chrome's virtual time, and virtual time does not cooperate reliably with CSS
animation or GIF playback (measured: a GIF does not advance at all under virtual time).
Making progress an **input** makes every frame reproducible and the easing curve free to
tune.

**The GIF encoder is hand-written.** This machine has no PIL / imageio / numpy / cv2 and
no ffmpeg, and GIF is the most reliable animated format for a README. The route: `sips`
converts PNG to 24-bit BMP (avoiding a hand-written PNG decoder), colours are counted
globally and quantised to 256, then LZW-encoded as GIF89a. No dithering — the UI is large
flat areas, and dithering would only fray the text edges.

Verification is not "it looked animated in a browser" (under headless it doesn't move at
all) but **a second, separate GIF decoder that reads it back and compares pixel by pixel
against the sources**: all 24 frames identical, with the per-frame diff counts recorded to
confirm there are no duplicate frames.

To regenerate:

```bash
cd tools/demoanim && python3 -m http.server 8906 &
for i in $(seq 0 23); do
  p=$(python3 -c "print(f'{$i/23:.4f}')")
  chrome --headless --window-size=900,600 --virtual-time-budget=4000 \
    --screenshot=/tmp/f$(printf %02d $i).png \
    "http://127.0.0.1:8906/anim.html?p=$p&lang=en"
done
python3 tools/make_gif.py docs/early-buyers-en.gif 110 --hold 1600 /tmp/f*.png
```

`tools/demoanim/data.js` holds the `early_buyers` card payload captured from a real run —
point it at a different contract and recapture.

---

## Fact sheet for writing posts

[PITCH.md](PITCH.md) is the reference for outward-facing copy: one-liners, quotable hard
numbers, a thread skeleton, and — importantly — **what must not be claimed** (for
instance, that the X narrative skill carries only 10% weight has to be stated up front),
plus a table of phrasing to avoid. Every number in it was checked against the code.

---

## Known limitations (important)

1. **X's public endpoints are rate-limited by IP** (hit it and you get a wall of
   429s). So KOL timelines go through a *background warmer plus disk cache*, about
   one account every 4s (roughly 10 minutes for a full 140-account round), cached
   for 30 minutes. Foreground requests take the gate **non-blocking** — if they
   can't get it they use the stale cache and push that account into the warmer's
   priority queue, so an analysis never stalls waiting on a rate limit. The cost
   is that KOL mentions can lag by up to ~30 minutes; the card states coverage
   explicitly (`N/M cached`).
2. **Search engines are sensitive to script traffic.** Web search has its own slow
   gate plus a 30-minute cache: a cache hit returns instantly; a miss with an idle
   gate queries inline; a cooling gate defers to the background so the next
   request for the same CA has it. The card shows which state it's in rather than
   pretending "nobody is discussing this".
3. **Search engines haven't indexed tokens that are hours old.** Freshly launched
   tokens can only be covered by KOL timelines. Zero hits inside the window is
   normal — read the "narrative peak" line and the coverage figure to distinguish
   "nobody's talking", "the heat has passed" and "not indexed yet".
4. **Most Chinese platforms serve scripts a bot-check page**, so Web2 narrative
   sources often come back without a title and only show the platform and link.
   That doesn't affect the conclusion that the token *has* Web2 narrative backing.
5. **Not every X account is readable.** syndication only returns data for accounts
   that allow embedding; small or restricted accounts come back empty and show a
   grey dot in the KOL panel. When a project account is unreadable, the skill
   degrades to parsing only the "origin tweet" upstream provided.
6. **This is a rule engine, not an LLM.** Every conclusion comes from the
   deterministic rules in `skills.py` / `skills.js`, and every deduction states its
   reason. The upside is explainability, reproducibility and zero API cost; the
   cost is that it won't do free-form cross-dimensional reasoning. To swap in an
   LLM brain, replace `route()` — the skill layer and data layer are reused as-is.
7. **BSC only.** Multi-chain needs `DEFAULT_CHAIN` opened up plus a chain selector
   in the frontend.
8. **Search engines barely cover X, and that is a structural ceiling.** X has
   blocked crawlers since 2023, and its content is essentially absent from every
   public web index. Tested on one contract (`0x5c32f762…227777`) that has plenty
   of CA-bearing posts in X's own search: Bing, Brave, DDG, Yandex, Mojeek,
   Startpage, searx, Qwant and every Nitter fork returned zero.
   **So "zero search results" does not imply "nobody is discussing it"** — the
   card copy says exactly that, and the skill does not deduct for a miss.
   To judge real volume, search inside X directly.
   The real fix is reaching X's own search (official API or a logged-in session),
   and that is **deliberately not implemented**: the former runs ~\$200/month, the
   latter violates X's ToS and risks the account. This is why the X narrative skill
   carries only 10% weight — it is supporting evidence, not a primary signal.

---

## License

**[AGPL-3.0-or-later](LICENSE)** — see [NOTICE](NOTICE) for the additional grant.

This was MIT until 2026-08. The reason for the change is what this project *is*: a
Chrome extension **loaded in developer mode, reviewed by no store**. Under a permissive
licence anyone can fork it, add wallet-signing code, rename it and redistribute — while
the original promise that it "never touches your private key" travels along with the
name. AGPL does not prevent that outright; it removes the incentive, because a derivative
must ship its source under the same terms, so the added code is visible.

Section 13 (remote network interaction) matters here too: running a modified version as a
network service obliges the operator to offer that modified source to its users. A hosted
"MemeX Agent" that quietly changed the scoring rules cannot stay closed.

Two things worth stating plainly:

- **A licence change is not retroactive.** Anyone who obtained a copy while this was MIT
  keeps their MIT rights to that copy, permanently. The new terms govern copies
  distributed from here on.
- **The single-file demo contributed to
  [skillmarket-demos](https://github.com/GMGNAI/skillmarket-demos) is *also* offered
  under MIT** (see NOTICE). That repository carries no licence of its own, and an
  AGPL-only contribution would place obligations on the people accepting it. A
  contribution should not be a liability for the recipient.

---

*All output is information aggregation only and does not constitute investment advice.*


---

📡 Signals: [free trading signals — daily picks](https://194-242-56-10.sslip.io/m/gh)
