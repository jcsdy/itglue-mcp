import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { itglueList, itglueRequest, jsonApi, seg } from "../itglue/client.js";
import {
  CREATE, defineTool, idArg, listResult, orgFilterArg, orgIdArg, pageArgs, PSA_TOGETHER, psaArgs, psaTogether, READ, sortArg, text, TOGGLE, toPage, UPDATE
} from "./common.js";

const RMM_TYPES = [
  "addigy", "aem", "atera", "auvik", "managed-workplace", "continuum", "jamf-pro", "kaseya-vsa", "automate", "log-me-in",
  "msp-rmm", "meraki", "msp-n-central", "ninja-rmm", "panorama9", "pulseway-rmm", "syncro", "watchman-monitoring", "office365", "vsa-x"
] as const;

const SYNC_NOTE =
  "If the record syncs from a PSA or RMM, the next sync may undo this, so change it there first.";

const locationFields = {
  country_id: idArg("Country ID").optional(),
  region_id: idArg("Region or state ID").optional(),
  address_1: z.string().optional().describe("Address line 1"),
  address_2: z.string().optional().describe("Address line 2"),
  city: z.string().optional().describe("City"),
  postal_code: z.string().optional().describe("Postal or ZIP code"),
  phone: z.string().optional().describe("Phone number"),
  fax: z.string().optional().describe("Fax number"),
  notes: z.string().optional().describe("Notes"),
  primary: z.boolean().optional().describe("Whether this is the organization's main location")
};

export function registerAssetTools(server: McpServer): void {
  // ---- Configurations ----

  defineTool(
    server,
    "itglue_search_configurations",
    {
      title: "Search Configurations",
      description:
        "Search configurations (devices such as servers, workstations and firewalls). Returns { returned, totalCount, page, hasMore, configurations }.",
      inputSchema: z
        .strictObject({
          organization_id: orgFilterArg,
          name: text("Configuration name, or part of it").optional(),
          configuration_type_id: idArg("Configuration type ID").optional(),
          configuration_status_id: idArg("Configuration status ID").optional(),
          serial_number: text("Serial number").optional(),
          rmm_id: text("ID of the device in the RMM. Needs rmm_integration_type too.").optional(),
          rmm_integration_type: z.enum(RMM_TYPES).optional().describe("Which RMM rmm_id belongs to. Datto RMM is aem."),
          ...psaArgs,
          archived: z.boolean().optional().describe("true for archived ones only, false to leave them out"),
          sort: sortArg,
          ...pageArgs
        })
        .refine(psaTogether, PSA_TOGETHER)
        .refine(args => !args.rmm_id || Boolean(args.rmm_integration_type), "rmm_id needs rmm_integration_type"),
      annotations: READ
    },
    async ({ page_size, page_number, sort, ...filter }, signal) =>
      listResult("configurations", await itglueList("/configurations", { filter, sort, page: toPage({ page_size, page_number }), signal }))
  );

  defineTool(
    server,
    "itglue_get_configuration",
    {
      title: "Get Configuration",
      description: "Get one configuration (device) by its ID.",
      inputSchema: z.strictObject({ id: idArg("Configuration ID (from itglue_search_configurations)") }),
      annotations: READ
    },
    async ({ id }, signal) => itglueRequest({ path: `/configurations/${seg(id)}`, signal })
  );

  for (const archived of [true, false]) {
    defineTool(
      server,
      archived ? "itglue_archive_configuration" : "itglue_unarchive_configuration",
      {
        title: archived ? "Archive Configuration" : "Unarchive Configuration",
        description: archived
          ? `Archive a configuration, which hides it from normal views. itglue_unarchive_configuration brings it back. ${SYNC_NOTE} Confirm with the user first.`
          : `Bring an archived configuration back into normal views. ${SYNC_NOTE}`,
        inputSchema: z.strictObject({ configuration_id: idArg("Configuration ID") }),
        annotations: TOGGLE,
        write: true
      },
      async ({ configuration_id }, signal) =>
        itglueRequest({ method: "PATCH", path: `/configurations/${seg(configuration_id)}`, body: jsonApi("configurations", { archived }), signal })
    );
  }

  // ---- Locations ----

  defineTool(
    server,
    "itglue_search_locations",
    {
      title: "Search Locations",
      description:
        "Search locations: an organization's sites, with address and phone number. Returns { returned, totalCount, page, hasMore, locations }.",
      inputSchema: z
        .strictObject({
          organization_id: orgFilterArg,
          name: text("Location name, or part of it").optional(),
          city: text("City").optional(),
          region_id: idArg("Region or state ID").optional(),
          country_id: idArg("Country ID").optional(),
          ...psaArgs,
          sort: sortArg,
          ...pageArgs
        })
        .refine(psaTogether, PSA_TOGETHER),
      annotations: READ
    },
    async ({ page_size, page_number, sort, ...filter }, signal) =>
      listResult("locations", await itglueList("/locations", { filter, sort, page: toPage({ page_size, page_number }), signal }))
  );

  defineTool(
    server,
    "itglue_get_location",
    {
      title: "Get Location",
      description: "Get one location by its ID, including its address and phone number.",
      inputSchema: z.strictObject({ id: idArg("Location ID (from itglue_search_locations)") }),
      annotations: READ
    },
    async ({ id }, signal) => itglueRequest({ path: `/locations/${seg(id)}`, signal })
  );

  defineTool(
    server,
    "itglue_create_location",
    {
      title: "Create Location",
      description:
        "Add a location to an organization. IT Glue usually needs a country_id too; another location in the same country shows which one.",
      inputSchema: z.strictObject({ organization_id: orgIdArg, name: text("Location name"), ...locationFields }),
      annotations: CREATE,
      write: true
    },
    async ({ organization_id, ...attributes }, signal) =>
      itglueRequest({
        method: "POST",
        path: `/organizations/${seg(organization_id)}/relationships/locations`,
        body: jsonApi("locations", attributes),
        signal
      })
  );

  defineTool(
    server,
    "itglue_update_location",
    {
      title: "Update Location",
      description: "Change a location. Only the fields you send change.",
      inputSchema: z.strictObject({
        organization_id: orgIdArg,
        id: idArg("Location ID (from itglue_search_locations)"),
        name: text("Location name").optional(),
        ...locationFields
      }),
      annotations: UPDATE,
      write: true
    },
    async ({ organization_id, id, ...attributes }, signal) => {
      if (Object.keys(attributes).length === 0) throw new Error("Send at least one field to change, e.g. phone or city.");
      return itglueRequest({
        method: "PATCH",
        path: `/organizations/${seg(organization_id)}/relationships/locations/${seg(id)}`,
        body: jsonApi("locations", attributes),
        signal
      });
    }
  );

  // ---- Flexible assets ----

  defineTool(
    server,
    "itglue_list_flexible_asset_types",
    {
      title: "List Flexible Asset Types",
      description:
        "List the flexible asset types set up in IT Glue, e.g. LAN, Backup or Email. Use it to find the flexible_asset_type_id for itglue_search_flexible_assets.",
      inputSchema: z.strictObject({ ...pageArgs }),
      annotations: READ
    },
    async (args, signal) => listResult("flexibleAssetTypes", await itglueList("/flexible_asset_types", { page: toPage(args), signal }))
  );

  defineTool(
    server,
    "itglue_search_flexible_assets",
    {
      title: "Search Flexible Assets",
      description:
        "Search flexible assets of one type. Each asset's fields are in traits. Returns { returned, totalCount, page, hasMore, flexibleAssets }.",
      inputSchema: z.strictObject({
        flexible_asset_type_id: idArg("Flexible asset type ID (from itglue_list_flexible_asset_types)"),
        organization_id: orgFilterArg,
        name: text("Flexible asset name, or part of it").optional(),
        sort: sortArg,
        ...pageArgs
      }),
      annotations: READ
    },
    async ({ page_size, page_number, sort, ...filter }, signal) =>
      listResult("flexibleAssets", await itglueList("/flexible_assets", { filter, sort, page: toPage({ page_size, page_number }), signal }))
  );
}
