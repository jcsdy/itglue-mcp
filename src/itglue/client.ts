/**
 * Thin client for the IT Glue REST API (JSON:API). Every tool goes through this file.
 *
 * Rate limit: 3,000 requests per 5 minutes. A read that is told to wait 10 s or less is retried
 * once; anything else fails with the wait time. Writes are never repeated, so nothing is created twice.
 */
import { config } from "../config.js";
import { log } from "../log.js";

export type Id = string | number;
export type QueryValue = string | number | boolean | undefined | null;
/** An IT Glue record: id, type and its attributes, with camelCase keys. */
export type Item = Record<string, unknown> & { id: string; type: string };

export interface ItGlueRequest {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  query?: Record<string, QueryValue>;
  body?: unknown;
  signal?: AbortSignal;
}

interface Resource {
  id: string;
  type: string;
  attributes?: Record<string, unknown>;
}

interface JsonApiBody {
  data?: Resource | Resource[] | null;
  meta?: Record<string, unknown>;
  errors?: unknown;
}

export class ItGlueApiError extends Error {
  constructor(
    readonly status: number,
    detail: string
  ) {
    super(httpErrorMessage(status, detail));
  }
}

/** IT Glue asked us to wait (429, or 503 with Retry-After). */
export class ItGlueRateLimitError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterSeconds: number
  ) {
    super(`IT Glue is limiting requests (HTTP ${status}). Try again in ${retryAfterSeconds} s.`);
  }
}

function httpErrorMessage(status: number, detail: string): string {
  const suffix = detail ? ` Upstream said: ${detail}` : "";
  switch (status) {
    case 400:
    case 422:
      return `IT Glue rejected the request as invalid (HTTP ${status}). Check the arguments and IDs.${suffix}`;
    case 401:
      return `IT Glue rejected the API key (HTTP 401). Check ITGLUE_API_KEY and ITGLUE_REGION.${suffix}`;
    case 403:
      return `Permission denied (HTTP 403). The API key may not allow this, or IT Glue may restrict it by IP address.${suffix}`;
    case 404:
      return `Not found (HTTP 404). Check the ID; the search and list tools return valid ones.${suffix}`;
    default:
      return status >= 500 ? `IT Glue had a server error (HTTP ${status}).${suffix}` : `IT Glue returned HTTP ${status}.${suffix}`;
  }
}

/** Pulls a short human-readable message out of an error body. */
function extractDetail(text: string): string {
  if (!text) return "";
  try {
    const body = JSON.parse(text) as Record<string, unknown>;
    const errors = Array.isArray(body.errors) ? (body.errors as { title?: string; detail?: unknown }[]) : [];
    const messages = errors.map(e => (typeof e.detail === "string" ? e.detail : e.title)).filter(Boolean);
    const detail = messages.length > 0 ? messages.join("; ") : (body.message ?? body.error ?? body);
    return (typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 500);
  } catch {
    return text.replace(/\s+/g, " ").slice(0, 500);
  }
}

// ---- Rate limits ----

const DEFAULT_WAIT_S = 60;
const MAX_RETRY_WAIT_S = 10;

/** Whole seconds from a Retry-After header (seconds or HTTP date). */
function retryAfterSeconds(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = /^\d+$/.test(header.trim()) ? Number(header) : (Date.parse(header) - Date.now()) / 1000;
  return Number.isFinite(seconds) ? Math.max(1, Math.ceil(seconds)) : undefined;
}

// ---- Requests ----

/** Encodes a path segment. */
export const seg = (value: Id) => encodeURIComponent(String(value));

async function send(request: ItGlueRequest): Promise<JsonApiBody | null> {
  if (!config.itglueApiKey) throw new Error("IT Glue credentials are missing. Set ITGLUE_API_KEY and restart the server.");
  const url = new URL(`${config.itglueApiUrl}${request.path}`);
  for (const [key, value] of Object.entries(request.query ?? {})) {
    if (value === undefined || value === null) continue;
    url.searchParams.set(key, String(value));
  }
  const method = request.method ?? "GET";

  for (let attempt = 0; ; attempt++) {
    const signals = [AbortSignal.timeout(config.itglueRequestTimeoutMs)];
    if (request.signal) signals.push(request.signal);
    const sentAt = Date.now();
    let response: Response;
    let text: string;
    try {
      response = await fetch(url, {
        method,
        headers: {
          "x-api-key": config.itglueApiKey,
          Accept: "application/vnd.api+json",
          "Content-Type": "application/vnd.api+json"
        },
        body: request.body !== undefined ? JSON.stringify(request.body) : undefined,
        // Never follow redirects: they would carry the API key away from the configured host
        redirect: "error",
        signal: AbortSignal.any(signals)
      });
      text = await response.text();
    } catch (error) {
      if (request.signal?.aborted) throw error;
      const reason =
        error instanceof Error && error.name === "TimeoutError"
          ? `timed out after ${config.itglueRequestTimeoutMs} ms`
          : `failed: ${error instanceof Error ? ((error.cause as Error | undefined)?.message ?? error.message) : String(error)}`;
      const unsure = method === "GET" ? "" : " The change may still have been made, so check before trying again.";
      throw new Error(`Request to IT Glue ${reason}.${unsure}`);
    }
    log.debug("IT Glue API call", { method, path: url.pathname, status: response.status, ms: Date.now() - sentAt });

    const wait = retryAfterSeconds(response.headers.get("retry-after"));
    if (response.status === 429 || (response.status === 503 && wait !== undefined)) {
      if (method === "GET" && attempt === 0 && wait !== undefined && wait <= MAX_RETRY_WAIT_S) {
        await new Promise(resolve => setTimeout(resolve, wait * 1000));
        request.signal?.throwIfAborted();
        continue;
      }
      throw new ItGlueRateLimitError(response.status, wait ?? DEFAULT_WAIT_S);
    }
    if (!response.ok) throw new ItGlueApiError(response.status, extractDetail(text));
    if (!text.trim()) return null;
    let body: JsonApiBody;
    try {
      body = JSON.parse(text) as JsonApiBody;
    } catch {
      throw new Error(`IT Glue returned something other than JSON (HTTP ${response.status}): ${text.slice(0, 200)}`);
    }
    if (Array.isArray(body.errors) && body.errors.length > 0) throw new Error(`IT Glue reported an error: ${extractDetail(text)}`);
    return body;
  }
}

/** kebab-case keys to camelCase, at every level. */
function camelKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase()), camelKeys(v)])
  );
}

const toItem = (resource: Resource): Item => ({
  ...(camelKeys(resource.attributes ?? {}) as Record<string, unknown>),
  id: resource.id,
  type: resource.type
});

/** Calls the API and returns the record in the response, or null when there is none. */
export async function itglueRequest(request: ItGlueRequest): Promise<Item | null> {
  const data = (await send(request))?.data;
  const resource = Array.isArray(data) ? data[0] : data;
  return resource ? toItem(resource) : null;
}

/** The body for creating or updating a record. */
export const jsonApi = (type: string, attributes: Record<string, unknown>) => ({ data: { type, attributes } });

// ---- Lists ----

/** Largest page the API returns. */
export const MAX_PAGE_SIZE = 1000;

export interface PageRequest {
  size: number;
  number: number;
}

export interface Page {
  items: Item[];
  page: number;
  totalPages: number;
  totalCount: number;
}

export interface ListOptions {
  /** Filter names as IT Glue documents them, e.g. organization_id. */
  filter?: Record<string, QueryValue>;
  sort?: string;
  page: PageRequest;
  query?: Record<string, QueryValue>;
  signal?: AbortSignal;
}

export async function itglueList(path: string, { filter, sort, page, query, signal }: ListOptions): Promise<Page> {
  const filters = Object.entries(filter ?? {}).map(([key, value]) => [key.includes("[") ? `filter${key}` : `filter[${key}]`, value]);
  const body = await send({
    path,
    query: { ...query, ...Object.fromEntries(filters), sort, "page[size]": page.size, "page[number]": page.number },
    signal
  });
  const data = body?.data ?? [];
  const items = (Array.isArray(data) ? data : [data]).map(toItem);
  const meta = body?.meta ?? {};
  return {
    items,
    page: page.number,
    totalPages: Number(meta["total-pages"] ?? 1),
    totalCount: Number(meta["total-count"] ?? items.length)
  };
}

/** Pages read while looking for a name. */
const NAME_SEARCH_MAX_PAGES = 5;

/**
 * Finds records whose name contains `name`, ignoring case, by reading the list itself.
 * For lists where IT Glue's own name filter only finds exact matches or is ignored.
 */
export async function searchByName(
  fetchPage: (page: PageRequest) => Promise<Page>,
  name: string,
  page: PageRequest
): Promise<Page & { incomplete: boolean }> {
  const needle = name.toLowerCase();
  const matches: Item[] = [];
  let incomplete = false;
  for (let number = 1; ; number++) {
    const result = await fetchPage({ size: MAX_PAGE_SIZE, number });
    matches.push(...result.items.filter(item => typeof item.name === "string" && item.name.toLowerCase().includes(needle)));
    if (number >= result.totalPages) break;
    if (number === NAME_SEARCH_MAX_PAGES) {
      incomplete = true;
      break;
    }
  }
  const start = (page.number - 1) * page.size;
  return {
    items: matches.slice(start, start + page.size),
    page: page.number,
    totalPages: Math.max(1, Math.ceil(matches.length / page.size)),
    totalCount: matches.length,
    incomplete
  };
}
