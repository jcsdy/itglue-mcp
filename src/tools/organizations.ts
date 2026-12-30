import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { config } from "../config.js";
import { itglueList, itglueRequest, seg, searchByName } from "../itglue/client.js";
import { defineTool, idArg, listResult, orgFilterArg, pageArgs, PSA_TOGETHER, psaArgs, psaTogether, READ, sortArg, text, toPage } from "./common.js";

const METRIC_SORTS = ["id", "created", "viewed", "edited", "deleted", "date"] as const;
const DAY_MS = 86_400_000;
const MAX_METRIC_DAYS = 7;

const dateArg = (what: string) => z.iso.date().optional().describe(what);

/** IT Glue wants "start,end" with * for an open end, and rejects an open start or more than a week. */
function metricsDates(start?: string, end?: string): string | undefined {
  if (!start && !end) return undefined;
  if (!start) throw new Error("end_date needs a start_date. Omit both for IT Glue's default range.");
  if (!end) return `${start},*`;
  const days = (Date.parse(end) - Date.parse(start)) / DAY_MS;
  if (days < 0) throw new Error("end_date is before start_date.");
  if (days > MAX_METRIC_DAYS) {
    throw new Error(`IT Glue allows at most ${MAX_METRIC_DAYS} days between start_date and end_date; this is ${days}. Ask for one week at a time.`);
  }
  return `${start},${end}`;
}

export function registerOrganizationTools(server: McpServer): void {
  defineTool(
    server,
    "itglue_check_connection",
    {
      title: "Check IT Glue Connection",
      description:
        "Check that the server can reach IT Glue with its API key, and report whether write tools and password values are turned on. Use this first when other tools fail with auth errors.",
      inputSchema: z.strictObject({}),
      annotations: READ,
      trusted: true
    },
    async (_args, signal) => {
      const { totalCount } = await itglueList("/organizations", { page: { size: 1, number: 1 }, signal });
      return {
        ok: true,
        apiUrl: config.itglueApiUrl,
        organizations: totalCount,
        readOnly: config.readOnly,
        passwordValues: config.allowPasswordValues
      };
    }
  );

  defineTool(
    server,
    "itglue_search_organizations",
    {
      title: "Search Organizations",
      description:
        "Search organizations (customers), or list them all. Returns { returned, totalCount, page, hasMore, organizations }. Each organization's id is the organization_id other tools take.",
      inputSchema: z
        .strictObject({
          name: text("Organization name, or part of it").optional(),
          organization_type_id: idArg("Organization type ID").optional(),
          organization_status_id: idArg("Organization status ID").optional(),
          ...psaArgs,
          sort: sortArg,
          ...pageArgs
        })
        .refine(psaTogether, PSA_TOGETHER),
      annotations: READ
    },
    async (args, signal) => {
      const { name, organization_type_id, organization_status_id, psa_id, psa_integration_type, sort } = args;
      const filter = { organization_type_id, organization_status_id, psa_id, psa_integration_type };
      const page = toPage(args);
      if (!name) return listResult("organizations", await itglueList("/organizations", { filter, sort, page, signal }));
      // IT Glue's name filter only finds exact matches here: try that, then look for part of a name
      if (page.number === 1) {
        const exact = await itglueList("/organizations", { filter: { ...filter, name }, sort, page, signal });
        if (exact.items.length > 0) {
          return listResult("organizations", exact, ["Exact name match. Other organizations may contain this name too."]);
        }
      }
      const found = await searchByName(p => itglueList("/organizations", { filter, sort, page: p, signal }), name, page);
      return listResult("organizations", found, [found.incomplete && "Only the first 5,000 organizations were searched, so matches may be missing."]);
    }
  );

  defineTool(
    server,
    "itglue_get_organization",
    {
      title: "Get Organization",
      description: "Get one organization by its ID, including its notes and alert.",
      inputSchema: z.strictObject({ id: idArg("Organization ID (from itglue_search_organizations)") }),
      annotations: READ
    },
    async ({ id }, signal) => itglueRequest({ path: `/organizations/${seg(id)}`, signal })
  );

  defineTool(
    server,
    "itglue_search_user_metrics",
    {
      title: "Search User Metrics",
      description:
        "See how much each user created, viewed, edited and deleted, by organization, record type and date. Covers at most 7 days at a time.",
      inputSchema: z.strictObject({
        user_id: idArg("IT Glue user ID").optional(),
        organization_id: orgFilterArg,
        resource_type: text("Record type, e.g. Configuration, Password, Document or FlexibleAsset").optional(),
        start_date: dateArg("First day (UTC), YYYY-MM-DD"),
        end_date: dateArg("Last day (UTC), YYYY-MM-DD, up to 7 days after start_date. Needs start_date."),
        sort: z
          .enum(METRIC_SORTS.flatMap(field => [field, `-${field}`]))
          .optional()
          .describe("Field to sort by. Start with - for descending."),
        ...pageArgs
      }),
      annotations: READ,
      trusted: true
    },
    async ({ user_id, organization_id, resource_type, start_date, end_date, sort, ...paging }, signal) =>
      listResult(
        "metrics",
        await itglueList("/user_metrics", {
          filter: { user_id, organization_id, resource_type, date: metricsDates(start_date, end_date) },
          sort,
          page: toPage(paging),
          signal
        })
      )
  );
}
