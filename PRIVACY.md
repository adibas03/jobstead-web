# Privacy

This page describes exactly what the Jobstead web demo does with data. It matches the code in this repository; where a claim depends on code, the file is named so you can check it.

**Short version:** your messages, uploads and (if you use one) your API key pass through our server to the AI provider per request and are never stored, logged or retained. We keep only anonymous totals (country, job level band, counts of outcomes) and short-lived, one-way-hashed rate-limit counters.

The operator of a deployment is a **transient data processor** for the content that passes through, on both the free trial and the bring-your-own-key path. This is mitigated by never storing anything and keeping aggregate counts only. If you run your own deployment, you are that operator.

## 1. Consent

Nothing that carries your content or your key is sent until you tick the box and press **Agree and continue**. This covers the first message, **Find models** on the own-key dialog, and **Download my file**. One consent covers both paths, because the actions are the same; only the AI provider differs.

Your choice is remembered in this browser (`localStorage`, `jobstead.consent`) with a version number, so changed wording asks again. The server also refuses content requests that don't carry that consent version (`X-Jobstead-Consent`).

## 2. What passes through, and where it goes

| Data | From | To | Kept? |
|---|---|---|---|
| Your messages and the conversation so far | Browser | Proxy Worker, then the AI provider | **No** |
| Uploaded files (PDF/DOCX text is extracted in your browser; images are sent as image data) | Browser | Proxy Worker, then the AI provider | **No** |
| Your own API key, base URL and model (own-key path) | Browser (header) | Proxy Worker, then **your** endpoint only | **No** |
| The export request behind **Download my file**, including your "I applied / I skipped" choices | Browser | Proxy Worker, then the AI provider | **No** |
| Pressing **I applied** or **I skipped**: your choice plus a signed token the server issued earlier (role id and the coarse country/level values from §4.1) | Browser | Proxy Worker only. **Not sent to the AI provider** | Only as an anonymous +1 to the counters (§4.1); the token's one-time code is kept until it expires (§4.2) |

- **Free trial:** the AI provider is the one the operator configured (`SHARED_BASE_URL` in `workers/proxy/wrangler.toml`). The operator's key is a Worker secret and never reaches your browser.
- **Your own key:** the key arrives in a request header, is placed in the `Authorization` header of a single outbound request to your base URL, and is dropped when the request ends. It is never assigned to global state, cached, written to storage or logged (`workers/proxy/src/provider.ts`, `workers/proxy/src/index.ts`). Your browser keeps it in this tab's memory only: closing or reloading the tab forgets it.
- The AI provider's own terms and privacy policy apply to what it receives.

## 3. What is never stored

No conversation content, uploaded file, prompt, resume, cover letter, profile, API key, IP address, browser id or session id is written to disk, Cloudflare KV, a Durable Object, the Cache API, or logs.

- The Workers contain no logging calls, and Cloudflare observability and logs are disabled in both `wrangler.toml` files.
- Error responses are generic and don't echo request content.
- The proxy holds the reply text in memory only while streaming it, to detect event tags and, on export, the file markers.

## 4. What is stored on the server

### 4.1 Anonymous counters (`workers/proxy/src/counters-do.ts`)

One table: `(dimension, bucket, outcome) → count`. The only write is `count + 1`.

- **Dimensions** (each counted separately, never combined with each other):
  - applicant country: ISO alpha-3, country level only;
  - applicant level: `intern`, `entry`, `mid`, `senior`, `lead`, `manager` or `executive`;
  - job country: ISO alpha-3.
- **Unclassified values** are counted as `unknown`. `unknown_resolved` records that an unknown was later classified.
- **Outcomes:** jobs reviewed, apply / skip recommended, I applied, I skipped, resume generated, cover letter generated, file downloaded.

There is no per-user row, no identifier and no timestamp per event. Country × level × outcome is never stored together, which is a re-identification safeguard.

The AI reports these coarse values in hidden tags, which the server strips before display. Tags can also carry the company, job title and posting URL. Those are passed only to your browser, for the optional tracker, and are never counted or stored server-side.

### 4.2 Rate-limit records (`workers/proxy/src/limits-do.ts`)

These exist to enforce the free-trial allowance and the daily cap.

- Your IP address, Cloudflare's coarse country for it, and a random browser id are combined, **in memory**, into one-way HMAC hashes with a secret and the current 3-hour window number. The raw values are discarded; only the hashes are used.
- Under those hashes, the server keeps:
  - integer counts (messages used, resumes, cover letters, whether the one post-limit download was used);
  - the random ids of in-flight and completed requests, so a **Resend** is not charged twice.
- Each window's records are **deleted shortly after the window ends**. Because the window number is part of the hash, a new window produces unrelated keys.
- The daily cap is one integer per UTC day, deleted after the day ends.
- "I applied / I skipped" buttons use a signed token. Its random single-use nonce is kept until the token expires (7 days), then deleted.

These records are friction against abuse, not identification. Clearing site data or changing network starts a fresh allowance.

### 4.3 Public data cache (Cloudflare KV)

KV holds:
- copies of the public `Jobstead.md` file and its version list, from GitHub;
- the latest aggregate counter snapshot, as served on the Home page.

## 5. What stays in your browser

| Where | What |
|---|---|
| `localStorage` | Theme choice, consent version, a random browser id (friction signal above), whether the tracker is on |
| `sessionStorage` | A random per-tab id (fallback friction signal) |
| IndexedDB (`jobstead` database) | The optional tracker: company, title, URL and status of roles you reviewed. **Never sent to the server.** Off by default. |
| Memory only | The conversation, attachments, your API key, the downloaded file preview |

The conversation is lost when you close or reload the page, unless you download your file.

## 6. Your downloaded file

**Download my file** asks the AI to produce your `Jobstead.md` from this conversation. It includes the profile, applications and other details you shared. Getting that copy is the point of the demo.

The file is generated in that one request, returned to your browser and saved by your browser. The server does not keep it.

## 7. Other services involved

- **Cloudflare** runs the Workers and may process your IP address as infrastructure.
- **GitHub Pages** hosts the static site and may log requests.
- Both act under their own privacy policies.
- Fonts are bundled with the site, so no font CDN is contacted. The Home page description is built into the page at deploy time, so your browser doesn't fetch it from GitHub.

## 8. Your rights

The server keeps nothing that identifies you, so there is nothing to access, correct or delete about you. Rate-limit records expire within hours. To remove what's in your browser, clear this site's data.

Questions about a specific deployment go to its operator. For this repository, open an issue.
