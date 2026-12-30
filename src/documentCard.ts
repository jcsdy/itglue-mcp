/**
 * Data and branding for the document card, an MCP Apps UI that hosts can show for
 * itglue_get_document. Hosts without MCP Apps support just get the document as JSON.
 */
import type { Item } from "./itglue/client.js";

export const DOCUMENT_CARD_URI = "ui://itglue-mcp/document-card.html";
export const DOCUMENT_CARD_MIME = "text/html;profile=mcp-app";

/** Tool _meta pointing at the card, in both the nested and the older flat form. */
export const DOCUMENT_CARD_TOOL_META = {
  ui: { resourceUri: DOCUMENT_CARD_URI },
  "ui/resourceUri": DOCUMENT_CARD_URI
};

/** Result _meta key the card reads its data from. Keep in sync with ui/document-card.ts. */
export const DOCUMENT_CARD_RESULT_KEY = "itglue-mcp/document-card";

/** Mirror of DocumentCard in ui/document-card.ts. */
export interface DocumentCard {
  id: string;
  name: string;
  organization?: string;
  folder?: string;
  archived: boolean;
  createdAt?: string;
  updatedAt?: string;
  sectionCount: number;
  sections: { heading: boolean; text: string }[];
}

const PREVIEW_SECTIONS = 6;
const PREVIEW_LENGTH = 300;

/** Plain-text preview of a section's HTML. The card only ever shows it as text. */
function preview(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PREVIEW_LENGTH);
}

const str = (value: unknown) => (typeof value === "string" && value ? value : undefined);

export function buildDocumentCard(doc: Item): DocumentCard | undefined {
  if (typeof doc.name !== "string" || !doc.name) return undefined;
  const sections = (Array.isArray(doc.content) ? (doc.content as Record<string, unknown>[]) : [])
    .map(section => ({ heading: /heading/i.test(String(section?.resourceType ?? "")), text: preview(str(section?.content) ?? "") }))
    .filter(section => section.text);
  return {
    id: doc.id,
    name: doc.name,
    organization: str(doc.organizationName),
    folder: doc.documentFolderId ? `#${String(doc.documentFolderId)}` : undefined,
    archived: doc.archived === true,
    createdAt: str(doc.createdAt),
    updatedAt: str(doc.updatedAt),
    sectionCount: sections.length,
    sections: sections.slice(0, PREVIEW_SECTIONS)
  };
}

/** Adds the MCP_BRAND_* settings to the card. With none set, the HTML is unchanged. */
export function brandCard(html: string, env: NodeJS.ProcessEnv = process.env): string {
  const brand = {
    name: env.MCP_BRAND_NAME,
    logoUrl: env.MCP_BRAND_LOGO_URL,
    primaryColor: env.MCP_BRAND_PRIMARY_COLOR,
    accentColor: env.MCP_BRAND_ACCENT_COLOR,
    bg: env.MCP_BRAND_BG,
    text: env.MCP_BRAND_TEXT
  };
  const entries = Object.entries(brand).filter(([, value]) => value);
  if (entries.length === 0) return html;
  // "<" is escaped so a value can't close the script tag; the function avoids "$" patterns
  const json = JSON.stringify(Object.fromEntries(entries)).replace(/</g, "\\u003c");
  return html.replace("<!-- BRAND_INJECT -->", () => `<script>window.__BRAND__=${json}</script>`);
}
