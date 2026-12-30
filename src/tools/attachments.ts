import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { itglueList, itglueRequest, jsonApi, seg } from "../itglue/client.js";
import { CREATE, defineTool, idArg, listResult, pageArgs, READ, text, toPage } from "./common.js";

const resourceArgs = {
  resource_type: z
    .enum([
      "checklists", "checklist_templates", "configurations", "contacts", "documents", "domains", "flexible_assets", "locations",
      "passwords", "ssl_certificates", "tickets"
    ])
    .describe("Kind of record"),
  resource_id: idArg("ID of the record")
};

const attachmentsPath = (args: { resource_type: string; resource_id: string | number }) =>
  `/${args.resource_type}/${seg(args.resource_id)}/relationships/attachments`;

export function registerAttachmentTools(server: McpServer): void {
  defineTool(
    server,
    "itglue_list_attachments",
    {
      title: "List Attachments",
      description: "List the files attached to a record, with their download URLs. Returns { returned, totalCount, page, hasMore, attachments }.",
      inputSchema: z.strictObject({ ...resourceArgs, ...pageArgs }),
      annotations: READ
    },
    async (args, signal) => listResult("attachments", await itglueList(attachmentsPath(args), { page: toPage(args), signal }))
  );

  defineTool(
    server,
    "itglue_create_attachment",
    {
      title: "Create Attachment",
      description:
        "Attach a file to a record. This is also how to put a picture in a document: attach it to the document, then use the returned downloadUrl as an <img src> in a section. IT Glue drops inline SVG and rejects data: images.",
      inputSchema: z.strictObject({
        ...resourceArgs,
        file_name: text("File name with its extension, e.g. network-diagram.png"),
        content: z
          .string()
          // IT Glue stores whatever it gets, so a leftover data: prefix would make a corrupt file
          .transform(value => value.replace(/^data:[^,]*;base64,/, "").replace(/\s+/g, ""))
          .refine(value => value.length > 0 && value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value), "must be base64")
          .describe("The file as base64. Requests to IT Glue can be up to 10 MB.")
      }),
      annotations: CREATE,
      write: true
    },
    async ({ file_name, content, ...record }, signal) =>
      itglueRequest({
        method: "POST",
        path: attachmentsPath(record),
        body: jsonApi("attachments", { attachment: { content, file_name } }),
        signal
      })
  );
}
