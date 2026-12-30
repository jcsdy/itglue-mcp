/**
 * Shared helpers for tool registration: schemas, result formatting, read-only gating.
 */
import type { CallToolResult, McpServer, ToolAnnotations } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { config } from "../config.js";
import { ItGlueRateLimitError, MAX_PAGE_SIZE, type Page, type PageRequest } from "../itglue/client.js";
import { log } from "../log.js";
import { hidePasswords } from "../passwordValues.js";
import { markUntrusted } from "../untrustedContent.js";

// ---- Shared argument schemas ----

/** IT Glue IDs are positive integers, so nothing else can reach a request path. */
export const idArg = (what: string) =>
  z.union([z.number().int().positive(), z.string().trim().regex(/^[1-9]\d{0,14}$|^[1-8]\d{15}$/, "must be a numeric IT Glue ID")]).describe(what);

export const orgIdArg = idArg("Organization ID (from itglue_search_organizations)");
export const orgFilterArg = orgIdArg.optional().describe("Only this organization (from itglue_search_organizations). Omit for all.");
export const text = (what: string) => z.string().trim().min(1).describe(what);

export const pageArgs = {
  page_size: z.number().int().min(1).max(MAX_PAGE_SIZE).default(50).describe("Results per page"),
  page_number: z.number().int().min(1).default(1).describe("Page to return")
};
export const sortArg = z
  .string()
  .regex(/^-?[a-z_]+$/, "must be a field name, optionally starting with -")
  .optional()
  .describe('Field to sort by, e.g. "name". Start with - for descending, e.g. "-updated_at".');

export const toPage = (args: { page_size: number; page_number: number }): PageRequest => ({ size: args.page_size, number: args.page_number });

const PSA_TYPES = ["manage", "autotask", "tigerpaw", "kaseya-bms", "pulseway-psa", "vorex"] as const;

export const psaArgs = {
  psa_id: text("ID of the record in the PSA. Needs psa_integration_type too.").optional(),
  psa_integration_type: z.enum(PSA_TYPES).optional().describe("Which PSA psa_id belongs to")
};
/** IT Glue only accepts a PSA ID together with the PSA it belongs to. */
export const psaTogether = (args: { psa_id?: string; psa_integration_type?: string }) => !args.psa_id || Boolean(args.psa_integration_type);
export const PSA_TOGETHER = "psa_id needs psa_integration_type";

// ---- Result formatting ----

type JsonValue = unknown;

/** Finds the largest array in the value (top level, or one level down), to trim when over the limit. */
function largestArray(value: JsonValue): { holder: Record<string, unknown> | null; key: string | null; array: unknown[] } | null {
  if (Array.isArray(value)) return { holder: null, key: null, array: value };
  if (!value || typeof value !== "object") return null;
  let best: { holder: Record<string, unknown>; key: string; array: unknown[] } | null = null;
  const visit = (obj: Record<string, unknown>) => {
    for (const [key, child] of Object.entries(obj)) {
      if (Array.isArray(child) && (!best || child.length > best.array.length)) best = { holder: obj, key, array: child };
    }
  };
  visit(value as Record<string, unknown>);
  if (!best) {
    for (const child of Object.values(value as Record<string, unknown>)) {
      if (child && typeof child === "object" && !Array.isArray(child)) visit(child as Record<string, unknown>);
    }
  }
  return best;
}

/**
 * Serialises API data as JSON text, staying under CHARACTER_LIMIT by returning fewer list
 * items (never by cutting JSON mid-way, unless a single item is itself too large).
 */
export function jsonText(data: JsonValue): string {
  const limit = config.characterLimit;
  let text = JSON.stringify(data ?? null);

  if (text.length > limit) {
    const copy = structuredClone(data);
    const target = largestArray(copy);
    if (target && target.array.length > 1) {
      const total = target.array.length;
      let keep = total;
      const render = (n: number) => {
        const sliced = target.array.slice(0, n);
        let shaped: JsonValue;
        if (target.holder && target.key) {
          target.holder[target.key] = sliced;
          shaped = copy;
        } else {
          shaped = sliced;
        }
        return JSON.stringify({
          _truncated: `Response too large: showing the first ${n} of ${total} items in "${target.key ?? "result"}". Use a smaller page_size or narrower filters to see the rest.`,
          data: shaped
        });
      };
      do {
        keep = Math.max(1, Math.floor(keep / 2));
        text = render(keep);
      } while (keep > 1 && text.length > limit);
    }
    if (text.length > limit) {
      text = `${text.slice(0, limit)}\n…[output cut at ${limit} characters; request less data]`;
    }
  }

  return text;
}

/** Drops null and empty-string fields. */
export function compact<T>(value: T): T {
  if (Array.isArray(value)) return value.map(compact) as T;
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null && v !== undefined && v !== "")
      .map(([k, v]) => [k, compact(v)])
  ) as T;
}

/** Standard shape for list tools. */
export const listResult = (key: string, page: Page, notes: (string | false | undefined)[] = []) => {
  const kept = notes.filter(Boolean);
  return {
    returned: page.items.length,
    totalCount: page.totalCount,
    page: page.page,
    hasMore: page.page < page.totalPages,
    ...(kept.length > 0 ? { notes: kept } : {}),
    [key]: page.items
  };
};

/** The body of a record, left out where a tool returns details only. */
export const withoutBody = <T extends Record<string, unknown> | null>(item: T) => (item ? { ...item, content: undefined } : item);

/** Adds result metadata (seen by the client app, not the model) to a tool's data. */
export class WithMeta {
  constructor(
    readonly data: unknown,
    readonly meta: Record<string, unknown>
  ) {}
}

// ---- Registration ----

export interface ToolSpec<S extends z.ZodObject> {
  title: string;
  description: string;
  inputSchema: S;
  annotations: ToolAnnotations;
  /** Write tools are hidden when READ_ONLY=true. */
  write?: boolean;
  /** Set when the result holds no text people typed into IT Glue, so it isn't marked as data. */
  trusted?: boolean;
  meta?: Record<string, unknown>;
}

export const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
export const CREATE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
export const UPDATE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };
/** Can be reversed with another tool, and repeating it changes nothing. */
export const TOGGLE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true };
export const DELETE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

/** Registers a tool whose handler returns API data. Failures become tool errors the model can read. */
export function defineTool<S extends z.ZodObject>(
  server: McpServer,
  name: string,
  spec: ToolSpec<S>,
  run: (args: z.infer<S>, signal: AbortSignal) => Promise<unknown>
): void {
  if (spec.write && config.readOnly) return;
  const register = server.registerTool.bind(server) as (
    name: string,
    config: Record<string, unknown>,
    cb: (args: z.infer<S>, ctx: { mcpReq: { signal: AbortSignal } }) => Promise<CallToolResult>
  ) => unknown;

  register(
    name,
    {
      title: spec.title,
      description: spec.description,
      inputSchema: spec.inputSchema,
      annotations: { title: spec.title, ...spec.annotations },
      ...(spec.meta ? { _meta: spec.meta } : {})
    },
    async (args, ctx) => {
      try {
        const result = await run(args, ctx.mcpReq.signal);
        const { data, meta } = result instanceof WithMeta ? result : { data: result, meta: undefined };
        const body = jsonText(compact(hidePasswords(data)));
        return {
          content: [{ type: "text", text: spec.trusted ? body : markUntrusted(body) }],
          ...(meta ? { _meta: meta } : {})
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log.warn("Tool call failed", { tool: name, error: message });
        return {
          content: [{ type: "text", text: `Error: ${message}` }],
          isError: true,
          ...(error instanceof ItGlueRateLimitError
            ? { structuredContent: { error_type: "rate_limited", retry_after_seconds: error.retryAfterSeconds } }
            : {})
        };
      }
    }
  );
}
