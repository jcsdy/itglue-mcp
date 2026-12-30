import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { buildDocumentCard, DOCUMENT_CARD_RESULT_KEY, DOCUMENT_CARD_TOOL_META } from "../documentCard.js";
import { type Id, ItGlueApiError, itglueList, itglueRequest, jsonApi, MAX_PAGE_SIZE, type Page, type PageRequest, searchByName, seg } from "../itglue/client.js";
import {
  CREATE, defineTool, DELETE, idArg, listResult, orgIdArg, pageArgs, READ, sortArg, text, TOGGLE, toPage, UPDATE, WithMeta, withoutBody
} from "./common.js";

const documentIdArg = idArg("Document ID (from itglue_search_documents)");
const sectionIdArg = idArg("Section ID (from itglue_list_document_sections)");
const contentArg = z.string().min(1).describe("Section content as HTML");

const sectionsPath = (documentId: Id) => `/documents/${seg(documentId)}/relationships/sections`;
const SECTION_TYPES = { heading: "Document::Heading", text: "Document::Text" } as const;

const sectionBody = (type: keyof typeof SECTION_TYPES, content: string) =>
  jsonApi("document-sections", { resource_type: SECTION_TYPES[type], content });

/**
 * IT Glue lists only documents outside folders unless asked otherwise. The first two filters both
 * mean "in any folder"; which one works depends on the account. The last is the root-only list.
 */
const ANY_FOLDER: Record<string, string>[] = [{ document_folder_id: "null" }, { "[document_folder_id][ne]": "" }, {}];

/** Reads an organization's document list, remembering which folder filter the account accepts. */
function documentLister(organizationId: Id, folderId: Id | undefined, sort: string | undefined, signal: AbortSignal) {
  const path = `/organizations/${seg(organizationId)}/relationships/documents`;
  const filters = folderId ? [{ document_folder_id: folderId }] : ANY_FOLDER;
  let index = 0;
  return {
    rootOnly: () => !folderId && index === ANY_FOLDER.length - 1,
    fetch: async (page: PageRequest): Promise<Page> => {
      for (;;) {
        try {
          return await itglueList(path, { filter: filters[index], sort, page, signal });
        } catch (error) {
          const rejected = error instanceof ItGlueApiError && (error.status === 400 || error.status === 422);
          if (!rejected || index === filters.length - 1) throw error;
          index++;
        }
      }
    }
  };
}

export function registerDocumentTools(server: McpServer): void {
  // ---- Reading ----

  defineTool(
    server,
    "itglue_search_documents",
    {
      title: "Search Documents",
      description:
        "Search one organization's documents, including those in folders. Returns { returned, totalCount, page, hasMore, documents } with details only; read a document with itglue_get_document. A document with no documentFolderId is not in a folder.",
      inputSchema: z.strictObject({
        organization_id: orgIdArg,
        name: text("Document name, or part of it").optional(),
        document_folder_id: idArg("Only documents in this folder (from itglue_list_document_folders)").optional(),
        sort: sortArg,
        ...pageArgs
      }),
      annotations: READ
    },
    async (args, signal) => {
      const lister = documentLister(args.organization_id, args.document_folder_id, args.sort, signal);
      const page = toPage(args);
      // IT Glue ignores its name filter when listing every folder, so names are matched here
      const found = args.name ? await searchByName(lister.fetch, args.name, page) : { ...(await lister.fetch(page)), incomplete: false };
      return listResult("documents", { ...found, items: found.items.map(item => ({ ...item, content: undefined })) }, [
        lister.rootOnly() &&
          "IT Glue would only list documents outside folders, so documents in folders are missing here. Search each folder with document_folder_id.",
        found.incomplete && "Only the first 5,000 documents were searched, so matches may be missing."
      ]);
    }
  );

  defineTool(
    server,
    "itglue_get_document",
    {
      title: "Get Document",
      description:
        "Get one document by its ID, with its sections in content. Shown as a card in apps that support MCP Apps. For a very long document, page through itglue_list_document_sections instead.",
      inputSchema: z.strictObject({ id: documentIdArg }),
      annotations: READ,
      meta: DOCUMENT_CARD_TOOL_META
    },
    async ({ id }, signal) => {
      const document = await itglueRequest({ path: `/documents/${seg(id)}`, signal });
      if (!document) return null;
      if (!Array.isArray(document.content)) {
        document.content = (await itglueList(sectionsPath(id), { page: { size: MAX_PAGE_SIZE, number: 1 }, signal })).items;
      }
      const card = buildDocumentCard(document);
      return card ? new WithMeta(document, { [DOCUMENT_CARD_RESULT_KEY]: card }) : document;
    }
  );

  defineTool(
    server,
    "itglue_list_document_sections",
    {
      title: "List Document Sections",
      description: "List a document's sections in order, with their IDs. Use it before changing a section.",
      inputSchema: z.strictObject({ document_id: documentIdArg, ...pageArgs }),
      annotations: READ
    },
    async (args, signal) => listResult("sections", await itglueList(sectionsPath(args.document_id), { page: toPage(args), signal }))
  );

  defineTool(
    server,
    "itglue_list_document_folders",
    {
      title: "List Document Folders",
      description:
        "List an organization's document folders with their IDs. IT Glue doesn't offer this on every account yet; a document's documentFolderId still shows which folder it is in.",
      inputSchema: z.strictObject({ organization_id: orgIdArg, name: text("Folder name, or part of it").optional(), ...pageArgs }),
      annotations: READ
    },
    async (args, signal) => {
      const path = `/organizations/${seg(args.organization_id)}/relationships/document_folders`;
      const fetchPage = (page: PageRequest) => itglueList(path, { page, signal });
      try {
        return listResult("folders", args.name ? await searchByName(fetchPage, args.name, toPage(args)) : await fetchPage(toPage(args)));
      } catch (error) {
        if (error instanceof ItGlueApiError && [401, 403, 404].includes(error.status)) {
          throw new Error(
            `Couldn't list folders. The organization ID may be wrong, or IT Glue doesn't offer folders to this API key. Use the documentFolderId on itglue_search_documents results instead. (${error.message})`
          );
        }
        throw error;
      }
    }
  );

  // ---- Documents ----

  defineTool(
    server,
    "itglue_create_document",
    {
      title: "Create Document",
      description:
        "Create a document in an organization, optionally with content. Without document_folder_id it goes outside any folder, and it can't be moved later through this server, so ask the user where it belongs. Publish it afterwards with itglue_publish_document.",
      inputSchema: z.strictObject({
        organization_id: orgIdArg,
        name: text("Document name"),
        content: z.string().min(1).optional().describe("Content as HTML, saved as one text section"),
        document_folder_id: idArg("Folder to create it in (from itglue_list_document_folders)").optional()
      }),
      annotations: CREATE,
      write: true
    },
    async ({ organization_id, name, content, document_folder_id }, signal) => {
      const document = await itglueRequest({
        method: "POST",
        path: `/organizations/${seg(organization_id)}/relationships/documents`,
        body: jsonApi("documents", { name, ...(document_folder_id ? { document_folder_id } : {}) }),
        signal
      });
      if (!document) throw new Error("IT Glue didn't return the new document. Look for it with itglue_search_documents before trying again.");
      if (content) {
        // IT Glue ignores content sent with the document itself: it has to be added as a section
        try {
          await itglueRequest({ method: "POST", path: sectionsPath(document.id), body: sectionBody("text", content), signal });
        } catch (error) {
          throw new Error(
            `Document ${document.id} was created, but adding its content failed: ${error instanceof Error ? error.message : String(error)} ` +
              "Don't create the document again. Check itglue_list_document_sections, and add the content with itglue_create_document_section if it's missing."
          );
        }
      }
      return withoutBody(document);
    }
  );

  const patchDocument = async (documentId: Id, attributes: Record<string, unknown>, signal: AbortSignal) =>
    withoutBody(await itglueRequest({ method: "PATCH", path: `/documents/${seg(documentId)}`, body: jsonApi("documents", attributes), signal }));

  defineTool(
    server,
    "itglue_update_document",
    {
      title: "Rename Document",
      description: "Rename a document. IT Glue doesn't allow moving it to another folder. To change its content, use the section tools.",
      inputSchema: z.strictObject({ document_id: documentIdArg, name: text("New name") }),
      annotations: UPDATE,
      write: true
    },
    async ({ document_id, name }, signal) => patchDocument(document_id, { name }, signal)
  );

  defineTool(
    server,
    "itglue_publish_document",
    {
      title: "Publish Document",
      description: "Publish a document so changes to its sections become visible. Use it after adding, changing or deleting sections.",
      inputSchema: z.strictObject({ document_id: documentIdArg }),
      annotations: TOGGLE,
      write: true
    },
    async ({ document_id }, signal) => withoutBody(await itglueRequest({ method: "PATCH", path: `/documents/${seg(document_id)}/publish`, signal }))
  );

  for (const archived of [true, false]) {
    defineTool(
      server,
      archived ? "itglue_archive_document" : "itglue_unarchive_document",
      {
        title: archived ? "Archive Document" : "Unarchive Document",
        description: archived
          ? "Archive a document, which hides it from normal views. itglue_unarchive_document brings it back. Confirm with the user first."
          : "Bring an archived document back into normal views.",
        inputSchema: z.strictObject({ document_id: documentIdArg }),
        annotations: TOGGLE,
        write: true
      },
      async ({ document_id }, signal) => patchDocument(document_id, { archived }, signal)
    );
  }

  defineTool(
    server,
    "itglue_delete_document",
    {
      title: "Delete Document",
      description:
        "Permanently delete a document and its sections. This can't be undone: use itglue_archive_document if it may be needed again. Confirm with the user first.",
      inputSchema: z.strictObject({ document_id: documentIdArg }),
      annotations: DELETE,
      write: true,
      trusted: true
    },
    async ({ document_id }, signal) => {
      // IT Glue only has a bulk delete for documents, which takes the IDs in the body
      await itglueRequest({
        method: "DELETE",
        path: "/documents",
        body: { data: [{ type: "documents", attributes: { id: Number(document_id) } }] },
        signal
      });
      return { document_id, deleted: true };
    }
  );

  // ---- Sections ----

  defineTool(
    server,
    "itglue_create_document_section",
    {
      title: "Add Document Section",
      description: "Add a section to the end of a document. Publish it afterwards with itglue_publish_document.",
      inputSchema: z.strictObject({
        document_id: documentIdArg,
        section_type: z.enum(["heading", "text"]).describe("Kind of section"),
        content: contentArg
      }),
      annotations: CREATE,
      write: true
    },
    async ({ document_id, section_type, content }, signal) =>
      itglueRequest({ method: "POST", path: sectionsPath(document_id), body: sectionBody(section_type, content), signal })
  );

  defineTool(
    server,
    "itglue_update_document_section",
    {
      title: "Update Document Section",
      description:
        "Replace all the content of a section. Read it first with itglue_list_document_sections. Publish it afterwards with itglue_publish_document.",
      inputSchema: z.strictObject({ document_id: documentIdArg, section_id: sectionIdArg, content: contentArg }),
      annotations: UPDATE,
      write: true
    },
    async ({ document_id, section_id, content }, signal) =>
      itglueRequest({
        method: "PATCH",
        path: `${sectionsPath(document_id)}/${seg(section_id)}`,
        body: jsonApi("document-sections", { content }),
        signal
      })
  );

  defineTool(
    server,
    "itglue_delete_document_section",
    {
      title: "Delete Document Section",
      description:
        "Permanently delete a section from a document. This can't be undone, so confirm with the user first. Publish it afterwards with itglue_publish_document.",
      inputSchema: z.strictObject({ document_id: documentIdArg, section_id: sectionIdArg }),
      annotations: DELETE,
      write: true,
      trusted: true
    },
    async ({ document_id, section_id }, signal) => {
      await itglueRequest({ method: "DELETE", path: `${sectionsPath(document_id)}/${seg(section_id)}`, signal });
      return { document_id, section_id, deleted: true };
    }
  );
}
