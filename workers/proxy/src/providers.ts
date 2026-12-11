/**
 * Known-provider request profiles.
 *
 * Every outbound AI request is built here. By default it is a plain
 * OpenAI-compatible request (Bearer auth, DEFAULT_PATHS). A provider that
 * needs something different gets one entry in PROVIDERS, matched on the base
 * URL's exact hostname, and overrides only what differs.
 *
 * Adding a provider: append an entry. Nothing else needs to change.
 *
 * KEY HANDLING: `apiKey` is only ever placed in the headers of the Request
 * returned for this one call, and callers pass that Request straight to
 * fetch() without binding it. Nothing here stores, caches or logs it.
 */

/** The requests the proxy makes to a provider. Paths are in DEFAULT_PATHS. */
export const ENDPOINT = {
  /** List the models a key can use. */
  models: 'models',
  /** Streamed chat completion. */
  chat: 'chat',
} as const;
export type Endpoint = (typeof ENDPOINT)[keyof typeof ENDPOINT];
export const ENDPOINTS: readonly Endpoint[] = Object.values(ENDPOINT);

export interface ProviderProfile {
  /** Short name, for tests and readability. */
  name: string;
  /** Exact hostnames this profile applies to (no subdomain matching). */
  hosts: readonly string[];
  /** Extra headers per endpoint, merged over the defaults. */
  headers?: Partial<Record<Endpoint, Record<string, string>>>;
  /** Path per endpoint, appended to the base URL, if it differs from the default. */
  paths?: Partial<Record<Endpoint, string>>;
  /** Auth headers, if the provider doesn't take `Authorization: Bearer`. */
  auth?: (apiKey: string) => Record<string, string>;
  /** A non-401/403 error that still means the key was rejected (status and response body). */
  keyRejected?: (status: number, body: string) => boolean;
  /** Turns an id from the model list into the name chat requests take. */
  modelId?: (id: string) => string;
}

export const PROVIDERS: readonly ProviderProfile[] = [
  {
    // OpenAI-compatible endpoint. Chat needs nothing extra; the model list
    // returns 400 without a version header.
    name: 'anthropic',
    hosts: ['api.anthropic.com'],
    headers: { [ENDPOINT.models]: { 'anthropic-version': '2023-06-01' } },
  },
  {
    // OpenAI-compatible endpoint at /v1beta/openai. A bad key comes back as
    // 400 ("Please pass a valid API key" / API_KEY_INVALID), not 401, and the
    // model list names models "models/gemini-…" while chat takes the bare name.
    name: 'gemini',
    hosts: ['generativelanguage.googleapis.com'],
    keyRejected: (status, body) => status === 400 && /API[ _]?KEY/i.test(body),
    modelId: (id) => id.replace(/^models\//, ''),
  },
];

export const DEFAULT_PATHS: Record<Endpoint, string> = {
  [ENDPOINT.models]: '/models',
  [ENDPOINT.chat]: '/chat/completions',
};

export const DEFAULT_HEADERS: Record<Endpoint, Record<string, string>> = {
  [ENDPOINT.models]: { Accept: 'application/json' },
  [ENDPOINT.chat]: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
};

const bearer = (apiKey: string) => ({ Authorization: `Bearer ${apiKey}` });

/** The profile for a base URL, or undefined for a generic OpenAI-compatible endpoint. */
export function providerFor(baseUrl: string): ProviderProfile | undefined {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  return PROVIDERS.find((p) => p.hosts.includes(host));
}

/** True when a provider's error response means the key was rejected. */
export async function isKeyRejected(baseUrl: string, res: Response): Promise<boolean> {
  if (res.status === 401 || res.status === 403) return true;
  const check = providerFor(baseUrl)?.keyRejected;
  if (res.ok || !check) return false;
  const body = await res.clone().text().catch(() => '');
  return check(res.status, body);
}

/** A model-list id as chat requests take it. */
export const modelIdFor = (baseUrl: string, id: string) => providerFor(baseUrl)?.modelId?.(id) ?? id;

/** Build the ready-to-send Request for one call to `endpoint`. */
export function buildRequest(endpoint: Endpoint, baseUrl: string, apiKey: string, body?: unknown): Request {
  const p = providerFor(baseUrl);
  return new Request(`${baseUrl}${p?.paths?.[endpoint] ?? DEFAULT_PATHS[endpoint]}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...DEFAULT_HEADERS[endpoint],
      ...p?.headers?.[endpoint],
      ...(p?.auth ?? bearer)(apiKey),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
