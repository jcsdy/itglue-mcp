/**
 * Environment-driven configuration. Everything is read once at startup.
 */

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function bool(name: string, fallback: boolean): boolean {
  const value = env(name);
  if (value === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function int(name: string, fallback: number): number {
  const value = env(name);
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed)) throw new Error(`${name} must be an integer, got "${value}"`);
  return parsed;
}

function list(name: string): string[] {
  return (env(name) ?? "")
    .split(",")
    .map(item => item.trim())
    .filter(Boolean);
}

function normaliseTeamDomain(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value.replace(/^https?:\/\//, "").replace(/\/+$/, "");
}

const REGION_URLS: Record<string, string> = {
  us: "https://api.itglue.com",
  eu: "https://api.eu.itglue.com",
  au: "https://api.au.itglue.com"
};

/** API base URL: ITGLUE_API_URL when set, else the one for ITGLUE_REGION. */
function resolveApiUrl(): string {
  const explicit = env("ITGLUE_API_URL");
  if (explicit) return explicit.replace(/\/+$/, "");
  const region = (env("ITGLUE_REGION") ?? "us").toLowerCase();
  if (!Object.hasOwn(REGION_URLS, region)) {
    throw new Error(`ITGLUE_REGION must be one of ${Object.keys(REGION_URLS).join(", ")}, got "${region}"`);
  }
  return REGION_URLS[region];
}

export const config = {
  // ---- IT Glue upstream ----
  itglueApiUrl: resolveApiUrl(),
  itglueApiKey: env("ITGLUE_API_KEY"),
  itglueRequestTimeoutMs: int("ITGLUE_REQUEST_TIMEOUT_MS", 60_000),
  /**
   * Let itglue_get_password return the password itself. Off by default: values are then never
   * requested, and password-like fields are hidden in every result.
   */
  allowPasswordValues: bool("ALLOW_PASSWORD_VALUES", false),
  /** Label text stored in IT Glue as data, so the model doesn't follow instructions in it. */
  untrustedMarkers: bool("ITGLUE_UNTRUSTED_MARKERS", true),

  // ---- MCP server ----
  transport: (env("TRANSPORT") ?? "http").toLowerCase() as "http" | "stdio",
  host: env("HOST") ?? "0.0.0.0",
  port: int("PORT", 8080),
  mcpPath: env("MCP_PATH") ?? "/mcp",
  /** Hostnames accepted in the Host header (DNS-rebinding protection). Empty = accept any. */
  allowedHosts: list("ALLOWED_HOSTS"),
  /** Hide every tool that changes data. On by default: set READ_ONLY=false to enable them. */
  readOnly: bool("READ_ONLY", true),
  characterLimit: int("CHARACTER_LIMIT", 50_000),

  // ---- Inbound auth ----
  /** One or more static bearer tokens (comma-separated). */
  bearerTokens: list("MCP_BEARER_TOKEN"),
  /** Cloudflare Zero Trust team domain, e.g. "acme.cloudflareaccess.com". */
  cfAccessTeamDomain: normaliseTeamDomain(env("CF_ACCESS_TEAM_DOMAIN")),
  /** Application Audience (AUD) tag(s) of the Access application, comma-separated. */
  cfAccessAud: list("CF_ACCESS_AUD"),
  /** Explicitly allow running HTTP with no inbound auth (e.g. trusted private network only). */
  allowUnauthenticated: bool("ALLOW_UNAUTHENTICATED", false),
  logLevel: (env("LOG_LEVEL") ?? "info").toLowerCase()
};

export const itglueConfigured = Boolean(config.itglueApiKey);

export type Config = typeof config;
