import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { config } from "../config.js";
import { itglueList, itglueRequest, seg } from "../itglue/client.js";
import { defineTool, idArg, listResult, orgFilterArg, pageArgs, READ, sortArg, text, toPage } from "./common.js";

/** Spread over a password entry to drop its secrets, whatever IT Glue sent. */
const NO_SECRETS = { password: undefined, otpSecret: undefined };

export function registerPasswordTools(server: McpServer): void {
  defineTool(
    server,
    "itglue_search_passwords",
    {
      title: "Search Password Entries",
      description:
        "Search password entries. Returns details such as name, username, URL and when the password last changed, never the password itself. Returns { returned, totalCount, page, hasMore, passwords }.",
      inputSchema: z.strictObject({
        organization_id: orgFilterArg,
        name: text("Name of the entry, or part of it").optional(),
        password_category_id: idArg("Password category ID").optional(),
        url: text("URL saved on the entry").optional(),
        archived: z.boolean().optional().describe("true for archived ones only, false to leave them out"),
        sort: sortArg,
        ...pageArgs
      }),
      annotations: READ
    },
    async ({ page_size, page_number, sort, ...filter }, signal) => {
      const page = await itglueList("/passwords", {
        filter,
        sort,
        page: toPage({ page_size, page_number }),
        query: { show_password: false },
        signal
      });
      return listResult("passwords", { ...page, items: page.items.map(item => ({ ...item, ...NO_SECRETS })) });
    }
  );

  const id = idArg("Password entry ID (from itglue_search_passwords)");
  const title = "Get Password Entry";

  if (!config.allowPasswordValues) {
    defineTool(
      server,
      "itglue_get_password",
      {
        title,
        description: "Get the details of one password entry by its ID. The password itself is not available: password values are turned off on this server.",
        inputSchema: z.strictObject({ id }),
        annotations: READ
      },
      async (args, signal) => {
        const entry = await itglueRequest({ path: `/passwords/${seg(args.id)}`, query: { show_password: false }, signal });
        return entry && { ...entry, ...NO_SECRETS };
      }
    );
    return;
  }

  defineTool(
    server,
    "itglue_get_password",
    {
      title,
      description:
        "Get one password entry by its ID. The password itself is only included with show_password: true. Use that only when the user asks for this password.",
      inputSchema: z.strictObject({ id, show_password: z.boolean().default(false).describe("true to include the password itself") }),
      annotations: READ
    },
    async ({ id: entryId, show_password }, signal) => {
      const entry = await itglueRequest({ path: `/passwords/${seg(entryId)}`, query: { show_password }, signal });
      return entry && !show_password ? { ...entry, ...NO_SECRETS } : entry;
    }
  );
}
