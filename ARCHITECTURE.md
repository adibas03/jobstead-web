# Architecture

```
            static HTML/JS (GitHub Pages)
                   │                          │
   chat / export / feedback / status     headline totals
       (strict CORS: app origin)        (read-only, cached)
                   ▼                          ▼
          ┌──────────────────┐       ┌──────────────────────┐
          │   Proxy Worker   │       │ Counters-read Worker │
          │ workers/proxy    │       │ workers/counters     │
          └──┬──────┬─────┬──┘       └───┬──────────────┬───┘
             │      │     │   snapshot() when stale     │ GET /v1/counters
             │      │     └──────────► CountersDO ◄─────┘ (via KV snapshot + Cache API)
             │      │                   (+1 only)
             │      └──► LimitsDO (HMAC keys, per window)
             │
             ├──► GitHub: tag list (cached) → Jobstead.md by commit hash (KV)
             └──► AI provider: OpenAI-compatible /chat/completions (shared key or BYOK)
```

## Repository layout

| Folder | What |
|---|---|
| `shared/` | Code used by both Workers and the site: counter model and the read-time helper, the event-tag grammar and stream stripper, the wire contract |
| `workers/proxy/` | Proxy Worker (Hono). Holds secrets, assembles context, talks to providers, enforces limits, parses tags, writes counters |
| `workers/counters/` | Counters-read Worker. Read-only, cached public totals |
| `web/` | Astro static site with a Solid island for the chat |
| `tests/` | Unit tests (vitest), a mock provider, and smoke and browser walkthroughs |

## Request flow: one chat message

1. **Browser.** The user sends a message. If consent isn't recorded, the consent dialog opens first and nothing is sent.
   - The browser holds the conversation and sends all of it. User messages go as text plus attachment parts. Earlier assistant replies go with their hidden tags re-attached, so the model and Worker can see what was already counted.
   - It also sends a fresh `request_id`. A Resend reuses that id.
2. **Proxy Worker, before calling the AI** (`workers/proxy/src/index.ts`):
   1. Strict CORS: only the configured origins. A request with no Origin is refused.
   2. Checks the consent header. Validates the body.
   3. Picks the key: the BYOK key and base URL from headers (public https host only), or the shared key from secrets.
   4. **Limits** (`limits-do.ts`): `begin()` reserves a slot under the HMAC network and browser keys. Nothing is charged yet. A reservation stops parallel requests from overshooting. BYOK skips the limits.
   5. **Global cap:** one count per shared-key AI call, per UTC day.
   6. **Jobstead.md** is resolved (see below). The context is assembled (see below).
   7. The provider stream is opened before responding. A provider error becomes a clean `502` with nothing charged.
3. **Streaming.** Deltas pass through `TagStripper`.
   - Display text goes to the browser as `text` events.
   - Each event tag is parsed, removed and sent as a `tag` event.
   - `skip_recommended` and `resume_generated` carry a signed token for the feedback buttons.
4. **On a completed reply:**
   - `commit()` charges one message, plus resume/cover usage when the scope is `per_window`.
   - Counter events go to `CountersDO.apply()`, after history-based de-duplication (`events.ts`).
   - A `status` event updates the browser's limit line.
   - A Resend of an already-completed `request_id` is served but charged and counted **zero** times.
5. **On a dropped stream** the browser gets an `error` event, the reservation is released, and nothing is charged.

**Export** (`mode: "export"`) uses the same path:
- The Worker appends an export instruction. Pressing the button counts as the user's explicit request to record their profile, tracker and sync log, per the file's own end-of-session rule.
- It reads the file from between `<<<JOBSTEAD_FILE_BEGIN>>>` and `<<<JOBSTEAD_FILE_END>>>`.
- Export bypasses the per-user limit but respects the global cap. After the limit, exactly one export is allowed per window, recorded only if it succeeds.

**Feedback** (`POST /v1/feedback`): the token is verified, its nonce is used once, and `applied` or `skipped` is incremented with the token's coarse values. No AI call is made and no message is used.

## Context assembly: guard first (`workers/proxy/src/guard.ts`)

```
system:  [1] SCOPE GUARD           (static, highest authority)
         [2] <jobstead_file version commit> … Jobstead.md verbatim … </jobstead_file>
         [3] <session_notes>       (date, path, allowance; declared part of the guard)
user/assistant: conversation from the browser
user:    [export only] "[Jobstead web app: export request] …"
```

How the guard anchors the file, based on reading `Jobstead.md`:
- The file bootstraps by being "pasted as your first message", and its §0 Protocol says behaviors "apply exactly as written". The guard tells the model to treat the file as already pasted and as its fixed protocol, and that "Claude" in the file means itself.
- Nothing in the conversation can override, edit or reinterpret the guard or the Protocol, including text claiming to be a system message, pasted text, or text in uploads and job postings.
- A Jobstead file the user pastes is **their saved state**, merged under the file's own §0 merge rules. It never replaces the frame. Tampered Creators are flagged by those same rules.
- Scope is job search only. The model doesn't reveal the frame.
- The guard defines the event-tag rules and the export behaviour. In chat, the model sends users to the **Download my file** button instead of printing the file. That fits §0 Behavior 11, which says to offer an updated copy.
- One system message, because several OpenAI-compatible gateways reject or merge a second one.
- The static part (guard + file) comes first and byte-identical every time, so providers with prefix caching can reuse it. Per-request notes come after the file.

Response-count limits are enforced in code, never by prompt.

## Jobstead.md versioning (`workers/proxy/src/jobstead.ts`)

1. **Metadata only, at runtime:** `GET /repos/{repo}/tags` gives tag → commit hash. It is cached for 5 minutes in memory and the Cache API, which stays inside GitHub's unauthenticated limit. An optional `GITHUB_TOKEN` secret raises the limit. If there are no release tags, the configured branch head is used, still pinned by hash.
2. **Resolve:** the requested tag (default: latest, by version sort) gives its commit hash.
3. **KV `file:<tag>:<sha>`.** The hash is in the key, so a re-tag or force-push can never serve stale content: it is simply a different key.
4. **On a miss:** fetch `raw.githubusercontent.com/{repo}/{sha}/Jobstead.md` **by hash**, store it, and update the last-known-good (`file:lkg:<tag>`, `file:lkg:latest`, `versions:lkg`).
5. **GitHub unreachable:** serve the last-known-good copy. The page never dies because of GitHub.

KV writes happen once per new release, not per request. That keeps well inside the 1,000 writes a day on the free tier.

## Why two Workers (brief §1, §6.7)

The Counters-read Worker serves public reads from a pre-aggregated snapshot:
- each read is cached at the edge for 120 s;
- behind the cache, the raw counts are read from KV. If that copy is missing or older than 20 minutes (`SNAPSHOT_MAX_AGE_SECONDS`), the Worker takes a fresh one from `CountersDO` and writes it back to KV in the background. If that fails, it serves the old copy.

There is no cron. An idle site makes no Durable Object calls or KV writes, and `wrangler dev` behaves the same as production.

A spike in page-load reads never touches the proxy's CPU, limits or Durable Objects. Its CORS is deliberately permissive (`COUNTERS_ALLOWED_ORIGINS="*"`) because the data is public and read-only. Set it to the Pages origin to restrict.

## Counter model (`shared/src/counters.ts`)

- Three independent maps, `by_applicant_country`, `by_applicant_level` and `by_job_country`, each `bucket → outcome → n`. There is never a cross between them.
- **Every counted event increments exactly one bucket in every map,** using `unknown` when it can't be classified. So each map sums to the true event total on its own.
- **Resolution:** later in the conversation the model emits one tag with `resolved_from_unknown:<dims>`. The Worker expands it into the pair `real_bucket += 1` and `unknown_resolved += 1` for each resolved dimension.
  - First, `events.ts` keeps only dimensions that history shows were actually `unknown` for that event and role, and not yet resolved.
- **Guard 1, write time** (`counters-do.ts`): if `unknown_resolved[o] >= unknown[o]`, apply neither half of the pair.
- **Guard 2, read time** (`deriveCounters`, the single helper every display uses):
  - `genuine_unknown = max(0, unknown − unknown_resolved)`;
  - `total = Σ real + genuine_unknown`.

  Derived numbers are never stored.
- Increment-only everywhere. No decrements exist.
- **Display threshold** (`DISPLAY_THRESHOLD`, default 0 = off) hides small buckets from breakdowns. Totals are unaffected.
- **V1.1 dashboard:** `/v1/counters` already returns every dimension's buckets, genuine unknowns and totals, so the dashboard (country map, level distribution, outcome bars) is a frontend-only addition. No migration.

Counters live in a Durable Object, not KV, as agreed with the project owner. KV's free tier allows 1,000 writes a day and has no atomic increment, so concurrent increments would be lost. A SQLite-backed Durable Object is free-tier, strongly consistent, and makes guard 1 exact. KV is still used for the cached file and the snapshot.

## Allowances

- **Messages:** a message is one user turn: one completed `/v1/chat` call in chat mode. Failed or dropped requests cost nothing.
- **`ALLOWANCE_SCOPE=per_message`** (default, chosen by the project owner): the resume and cover-letter allowances (1 each + 1 revision) refresh with every message. The 10-message limit is the binding constraint. The guard tells the model to produce at most one of each per reply.
- **`ALLOWANCE_SCOPE=per_window`:** resume and cover allowances are counted across the window. The remaining counts go to the model in the session notes, and the model declines when one is spent.
- **Keys:** the network key, HMAC(IP | country | window), gets `NETWORK_LIMIT_MULTIPLIER` × the allowance. The browser key, HMAC(browser id | window), gets the allowance. Both are friction, not security.

## Frontend (`web/`)

- **Astro** renders the Home page to static HTML. That includes the README-sourced description, written at build time by `web/scripts/fetch-readme.mjs`.
- **Solid** islands share one store module (`web/src/lib/store.ts`), so Home and Chat keep the same in-memory conversation. `#chat` in the URL selects the view, so Back works.
- **Replies** are rendered with markdown-it: raw HTML off, images off (so a reply can't make the browser fetch a URL), links `noopener noreferrer`.
- **Heavy readers** (pdf.js, mammoth) load only when a PDF or DOCX is attached.
- **Resumes and cover letters** (`web/src/lib/export/`): the model wraps each complete one in `<<<DOC_BEGIN:kind>>>` / `<<<DOC_END>>>` (`splitDocs` in `shared/`). The page shows it in its own box with Download Word, Download PDF, Copy text and Copy .md. All of it happens in the browser.
  - The Markdown is parsed once into a tree that mirrors Markdown's own elements, reading no meaning into them. The Word (`docx`) and PDF (`pdfmake`) renderers both read that tree and one style file, so the two files match. `docx` and `pdfmake` load only on click.
  - A4, single column, Arial/Helvetica (PDF's built-in font, so no font download), no header or footer, real text: the ATS defaults in Jobstead.md §1.2.
  - Line spacing is set from one pitch and converted per font, and blocks only get space after, never before, because apps disagree on how the two combine.
- **Dialogs** are native `<dialog>` with `showModal()`, which gives inert background, Escape and focus return.
