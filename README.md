# jobstead-web

A free, open-source, no-signup page for trying [Jobstead](https://github.com/adibas03/jobstead) in the browser: paste a job posting, get an honest fit check, tailor if it's worth it, and walk away with your own `Jobstead.md`.

This is a **try-it demo**. The real product is the file itself, run in your own AI chat. The page nudges toward that: bring your own key, and download your file to keep going elsewhere.

- How it works: [ARCHITECTURE.md](./ARCHITECTURE.md)
- Data practices: [PRIVACY.md](./PRIVACY.md)

## What's in here

| Folder | What |
|---|---|
| `web/` | Static site (Astro + Solid) for GitHub Pages |
| `workers/proxy/` | Proxy Worker (Cloudflare, Hono): secrets, context, AI calls, limits, counters |
| `workers/counters/` | Counters-read Worker: public, read-only, cached totals |
| `shared/` | Counter math, event-tag grammar, wire types (used by all three) |
| `tests/` | Unit tests, a mock AI provider, smoke and browser walkthroughs |

## Framework choices

| Layer | Choice | Why |
|---|---|---|
| Site | **Astro** (static output) | The Home page, including the README-sourced description and SEO tags, ships as plain HTML. The interactive parts are islands, so only the chat loads JavaScript. It exports straight to GitHub Pages. |
| Interactive UI | **Solid** | Fine-grained reactivity with a very small runtime and no virtual DOM. A streaming chat updates one text node per frame rather than re-rendering a tree. It plugs into Astro with an official integration. |
| Markdown | **markdown-it** | The standard, maintained CommonMark renderer. Raw HTML and images are disabled for safety. |
| PDF / DOCX text | **pdf.js**, **mammoth** | Both mature and maintained. Loaded only when such a file is attached. |
| Worker router | **Hono** | Tiny and Workers-native. The counters Worker is small enough to need no router. |
| State | **Durable Objects (SQLite)** + **KV** | Durable Objects give exact, atomic counters and rate limits on the free plan. KV caches the public Jobstead file and the counter snapshot. See ARCHITECTURE.md for why counters aren't in KV. |
| Fonts | **@fontsource** IBM Plex Mono / Sans | The design's fonts, self-hosted, so visitors make no request to a font CDN. |

GitHub Pages, GitHub Actions, Cloudflare Workers Free (with free SQLite Durable Objects, and KV).

## Run it locally

```bash
npm install
```

1. Start a mock AI provider so you don't need a real key:

```bash
node tests/mock/provider.mjs 8799
```

2. Configure the proxy. Create `workers/proxy/.dev.vars` (git-ignored):

```
SHARED_BASE_URL=http://127.0.0.1:8799/v1
SHARED_MODEL=mock-large
SHARED_API_KEY=dev
RL_SECRET=dev-secret
ALLOWED_ORIGINS=http://localhost:4321
```

3. Run the Workers. Each command runs in the foreground, so give each its own terminal:

```bash
npm run dev:proxy
```

```bash
npm run -w workers/counters dev -- --port 8788
```

4. Run the site:

```bash
cp web/.env.example web/.env
```

```bash
npm run dev:web
```

When run locally, the proxy may not reach GitHub. It then serves the last-known-good copy of `Jobstead.md` from local KV. To seed one, see `tests/README.md`.

Tests:

```bash
npm test
```

```bash
npm run typecheck
```

```bash
node tests/mock/smoke.mjs
```

```bash
node tests/e2e/walkthrough.mjs /tmp/shots
```

The last two need the local stack running.

## Deploy (fork and self-host)

### 1. Cloudflare (one time)

1. Create a free Cloudflare account and a KV namespace:

```bash
npx wrangler kv namespace create JOBSTEAD_KV
```

Note the id it prints.

2. Create an API token with the **Edit Cloudflare Workers** template. Note your account id.

3. Choose the free-trial provider. Any OpenAI-compatible endpoint works. Set `SHARED_BASE_URL` and `SHARED_MODEL` in `workers/proxy/wrangler.toml`, or as repository variables. The defaults (Anthropic's OpenAI-compatible endpoint and `claude-sonnet-5-5`) are only an example: pick what you're willing to pay for, and keep `GLOBAL_DAILY_CAP` in line with that budget.

### 2. GitHub repository settings

**Settings → Pages:** Source = **GitHub Actions**.

**Secrets** (Settings → Secrets and variables → Actions):

| Secret | What |
|---|---|
| `CLOUDFLARE_API_TOKEN` | The token from step 1.2 |
| `CLOUDFLARE_ACCOUNT_ID` | Your Cloudflare account id |

The proxy's own secrets are not stored in GitHub. They are set directly on the Worker in step 4.

**Variables:**

| Variable | Example | What |
|---|---|---|
| `CF_KV_NAMESPACE_ID` | `0f2a…` | KV namespace id from step 1.1 |
| `ALLOWED_ORIGINS` | `https://you.github.io` | Optional, overrides `wrangler.toml`. Exact origin(s) of your site, comma-separated (spaces are ignored). Strict CORS: anything else is refused |
| `PROXY_URL` | `https://jobstead-proxy.you.workers.dev` | Used by the site build |
| `COUNTERS_URL` | `https://jobstead-counters.you.workers.dev` | Used by the site build |
| `SHARED_BASE_URL`, `SHARED_MODEL` | | Optional, override `wrangler.toml` |
| `JOBSTEAD_REPO`, `JOBSTEAD_BRANCH` | `adibas03/jobstead`, `master` | Optional, source of the README description |
| `THEME_DEFAULT` | `system` | `system`, `light` or `dark` |

### 3. Deploy

Run **Deploy workers**, then **Deploy site**, from the Actions tab. Both also run on pushes to `master` and `dev` that touch their folders. Deploy the workers first: their URLs feed `PROXY_URL` and `COUNTERS_URL`.

### 4. Set the proxy's secrets (once)

These live only on the Worker, never in GitHub or `wrangler.toml`. Each command prompts for the value, so it doesn't end up in your shell history. Deploys keep them, so you only repeat this to rotate one.

```bash
cd workers/proxy
npx wrangler secret put SHARED_API_KEY   # the free-trial provider key
npx wrangler secret put RL_SECRET        # a long random string, e.g. from: openssl rand -base64 48
npx wrangler secret put GITHUB_TOKEN     # optional: raises the GitHub API rate limit for the version check
```

`RL_SECRET` keys the one-way rate-limit hashes and signs feedback tokens. Changing it resets everyone's current window and invalidates open feedback buttons. Without `SHARED_API_KEY` the free trial shows as unavailable, though own keys still work. Without `RL_SECRET`, every chat request fails.

### Keeping the description current

The Home page's "What is Jobstead?" text is pulled from the Jobstead README **at build time** and written into the HTML. The visitor's browser never fetches it. The text is extracted verbatim from fixed README sections, never rewritten. If a section can't be found, it falls back to the committed snapshot `web/src/data/readme-fallback.json`.

**Deploy site** rebuilds when the README changes, on the free tier only:
- **Daily check:** a scheduled run compares the README's blob hash with the last deployed one, and deploys only when it changed.
- **Immediate (optional):** the Jobstead repo can trigger a rebuild on README pushes with a workflow that calls the GitHub API: `POST /repos/<you>/jobstead-web/dispatches` with `{"event_type":"jobstead-readme-updated"}`. This needs a fine-grained token with Contents: write on this repo.

## Configuration reference

### Proxy Worker (`workers/proxy/wrangler.toml` `[vars]`, plus secrets)

| Name | Default | What |
|---|---|---|
| `ALLOWED_ORIGINS` | — | Strict CORS allowlist (exact origins) |
| `SHARED_BASE_URL`, `SHARED_MODEL` | example values | Free-trial provider |
| `SHARED_API_KEY` | secret | Free-trial key |
| `SHARED_MAX_TOKENS` | `6000` | Reply cap on the free trial (`max_tokens`) |
| `SHARED_EXPORT_MAX_TOKENS` | `20000` | Reply cap for **Download my file** on the free trial. The export rewrites the whole `Jobstead.md` (about 13k tokens), so it needs far more than a chat reply |
| `RL_SECRET` | secret | HMAC secret |
| `LIMIT_WINDOW_HOURS` | `3` | Allowance window |
| `LIMIT_MESSAGES` | `10` | Messages per window |
| `LIMIT_RESUMES`, `LIMIT_RESUME_REVISIONS` | `1`, `1` | Resume allowance |
| `LIMIT_COVER_LETTERS`, `LIMIT_COVER_REVISIONS` | `1`, `1` | Cover-letter allowance (only if the job needs one) |
| `ALLOWANCE_SCOPE` | `per_message` | `per_message`: resume/cover allowance refreshes with every message. `per_window`: counted across the window |
| `NETWORK_LIMIT_MULTIPLIER` | `3` | Allowance multiple for one network (IP + country), so shared networks aren't starved |
| `GLOBAL_DAILY_CAP` | `500` | Shared-key AI calls per UTC day, for everyone. When hit, the free trial pauses until the next UTC day |
| `JOBSTEAD_REPO`, `JOBSTEAD_BRANCH`, `JOBSTEAD_PATH` | `adibas03/jobstead`, `master`, `Jobstead.md` | Where the file comes from. Versions are its tags |
| `GITHUB_TOKEN` | optional secret | Higher GitHub API limit |

### Counters-read Worker

| Name | Default | What |
|---|---|---|
| `COUNTERS_ALLOWED_ORIGINS` | `*` | Read CORS. Public, read-only data, so open by default; set to your origin to restrict |
| `DISPLAY_THRESHOLD` | `0` (off) | Hide per-dimension buckets with fewer than N events. Totals are unchanged |
| `READ_CACHE_SECONDS` | `120` | Edge cache for computed responses |
| `SNAPSHOT_MAX_AGE_SECONDS` | `1200` | How old the counter snapshot may get. A read that finds it older refreshes it first. There is no cron, so an idle site costs nothing |

### Site (`web/.env`, all public)

`PUBLIC_PROXY_URL`, `PUBLIC_COUNTERS_URL`, `PUBLIC_REPO_URL`, `PUBLIC_WEB_REPO_URL`, `PUBLIC_THEME_DEFAULT`.

## Limits of the free tier to watch

- **Workers Free CPU (10 ms per request):** streaming parses each provider chunk, which is typically well under budget. Very long exports are the heaviest requests. If you see `exceeded CPU` errors on exports, lower `SHARED_EXPORT_MAX_TOKENS`, but keep it above the size of `Jobstead.md`, or downloads get cut off.
- **Durable Objects Free:** about four Durable Object requests per chat message, against a daily request allowance.
- **KV Free:** 1,000 writes a day. This app writes the counter snapshot at most about once per 20 minutes per busy region, and only while people are reading it, plus one or two writes per new Jobstead release.

## License

Apache-2.0. See [LICENSE](./LICENSE).
