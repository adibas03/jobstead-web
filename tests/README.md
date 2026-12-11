# Tests

- `shared.test.ts` (vitest, `npm test`): counter math (both guards), tag grammar and streaming stripper, history de-duplication and resolution filtering, export extraction.
- `mock/provider.mjs`: an OpenAI-compatible mock that streams canned replies with event tags. Messages containing "tailor", "skip", "fail" or "drop" trigger the matching case.
- `mock/smoke.mjs`: end-to-end checks against `wrangler dev`:
  - limits, Resend de-duplication, provider failure, dropped stream;
  - the post-limit one-time export;
  - feedback token single use;
  - consent, CORS and SSRF refusals.
- `e2e/walkthrough.mjs`, `e2e/states.mjs`: Playwright walkthroughs (desktop light, phone dark) that save screenshots.

## Local Jobstead.md when GitHub is unreachable

The proxy falls back to the last-known-good copy in KV. To seed local KV:

```bash
cd workers/proxy
python3 -c "import json;json.dump({'tag':'v3.7','sha':'local','body':open('../../../jobstead/Jobstead.md').read()},open('/tmp/lkg.json','w'))"
npx wrangler kv key put --local --binding JOBSTEAD_KV file:lkg:latest --path /tmp/lkg.json
```
