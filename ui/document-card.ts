/**
 * Renderer for the IT Glue document card (MCP Apps). Runs in the host's sandboxed iframe and shows
 * the itglue_get_document result. It only displays: nothing in it can change IT Glue.
 *
 * The server attaches the card data to the result's _meta (see src/documentCard.ts). Document text
 * is untrusted, so it only ever lands in text nodes (no innerHTML).
 *
 * The card is neutral unless the server injects window.__BRAND__ (MCP_BRAND_* settings).
 */
import { App } from "@modelcontextprotocol/ext-apps";

interface Brand {
  name?: string;
  logoUrl?: string;
  primaryColor?: string;
  accentColor?: string;
  bg?: string;
  text?: string;
}
declare global {
  interface Window {
    __BRAND__?: Brand;
  }
}

/** Mirror of DocumentCard in src/documentCard.ts — keep in sync. */
interface DocumentCard {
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

const brand: Brand = window.__BRAND__ ?? {};

// Apply any injected brand overrides onto the CSS custom properties.
function applyBrand(): void {
  const root = document.documentElement.style;
  if (brand.primaryColor) root.setProperty("--brand-primary", brand.primaryColor);
  if (brand.accentColor) root.setProperty("--brand-accent", brand.accentColor);
  if (brand.bg) root.setProperty("--brand-bg", brand.bg);
  if (brand.text) root.setProperty("--brand-text", brand.text);
}

const app = new App({ name: "IT Glue Document Card", version: "1.0.0" });

/** Create an element with a class and (safe, text-node) children. */
function el(
  tag: string,
  className = "",
  ...children: Array<Node | string | null>
): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const child of children) {
    if (child == null) continue;
    node.append(child); // strings become text nodes — never parsed as HTML
  }
  return node;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function field(label: string, value: string | undefined): HTMLElement | null {
  if (!value) return null;
  return el("div", "field", el("div", "field__label", label), el("div", "field__value", value));
}

function badge(text: string | undefined, cls: string): HTMLElement | null {
  return text ? el("span", `badge ${cls}`, text) : null;
}

function render(doc: DocumentCard): void {
  // Brand identity only renders when a brand was injected — the neutral
  // default card carries no identity at all.
  const brandId = el("span", "brandid");
  if (brand.logoUrl) {
    const logo = document.createElement("img");
    logo.src = brand.logoUrl;
    logo.alt = brand.name ?? "";
    logo.style.display = "inline-block";
    brandId.append(logo);
  }
  if (brand.name) brandId.append(el("span", "brand", brand.name));

  const shown = doc.sections.length;
  const heading = shown < doc.sectionCount ? `Preview (${shown} of ${doc.sectionCount} sections)` : "Preview";

  const body = el(
    "div",
    "card__body",
    el("div", "brandrow", brandId, el("span", "docid", `#${doc.id} · IT Glue`)),
    el("h1", "", doc.name),
    doc.archived ? el("div", "badges", badge("Archived", "badge--archived")) : null,
    el(
      "div",
      "grid",
      field("Organization", doc.organization),
      field("Folder", doc.folder),
      field("Created", doc.createdAt && fmtDate(doc.createdAt)),
      field("Updated", doc.updatedAt && fmtDate(doc.updatedAt)),
    ),
    shown > 0
      ? el(
          "div",
          "sections",
          el("div", "sections__h", heading),
          ...doc.sections.map((s) => el("div", s.heading ? "section section--heading" : "section", s.text)),
        )
      : null,
  );

  const root = document.getElementById("root")!;
  root.replaceChildren(el("div", "card", el("div", "card__bar"), body));
}

applyBrand();

// Must be set before connect() so the initial tool-result isn't missed.
app.ontoolresult = (result) => {
  const card = result._meta?.["itglue-mcp/document-card"] as DocumentCard | undefined;
  const root = document.getElementById("root")!;
  if (card?.id) render(card);
  else root.replaceChildren(el("p", "loading", "No document to show."));
};

app.connect();
