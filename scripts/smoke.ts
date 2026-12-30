/**
 * Self-check: starts a mock IT Glue API and the built server over HTTP, then exercises auth and
 * the tools. Exits non-zero on any failure.
 *
 *   npm run build && npm run smoke
 */
import { strict as assert } from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { documents, fail, SECRET, startMockItGlue, stats } from "./mock-itglue.js";

const MOCK_PORT = 4520;
const MCP_PORT = 4521;
const TOKEN = "test-bearer-token-0123456789";
const URL_BASE = `http://127.0.0.1:${MCP_PORT}`;

const mock = await startMockItGlue(MOCK_PORT);

function startServer(extraEnv: Record<string, string> = {}): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["dist/index.js"], {
    env: {
      PATH: process.env.PATH ?? "",
      TRANSPORT: "http",
      HOST: "127.0.0.1",
      PORT: String(MCP_PORT),
      ITGLUE_API_URL: `http://127.0.0.1:${MOCK_PORT}`,
      ITGLUE_API_KEY: "key",
      MCP_BEARER_TOKEN: TOKEN,
      CHARACTER_LIMIT: "5000",
      READ_ONLY: "false",
      ...extraEnv
    },
    stdio: ["ignore", "ignore", "pipe"]
  });
  return new Promise((resolve, reject) => {
    child.stderr!.on("data", (d: Buffer) => {
      const s = d.toString();
      if (process.env.DEBUG) process.stderr.write(s);
      if (s.includes("listening")) resolve(child);
    });
    child.on("exit", code => reject(new Error(`server exited ${code}`)));
  });
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => {
    child.once("exit", resolve);
    child.kill();
  });
}

async function connect() {
  const client = new Client({ name: "smoke", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${URL_BASE}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } }
    })
  );
  return client;
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${URL_BASE}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body)
  });

let server = await startServer();
try {
  // ---- inbound auth ----
  const listBody = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  assert.equal((await post(listBody)).status, 401, "request without bearer must be rejected");
  assert.equal((await post(listBody, { authorization: "Bearer wrong" })).status, 401, "wrong bearer must be rejected");
  const health = (await (await fetch(`${URL_BASE}/health`)).json()) as Record<string, unknown>;
  assert.equal(health.status, "ok");
  assert.equal(health.itglueConfigured, true);

  // ---- older clients: classic initialize handshake ----
  const init = await post(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "legacy", version: "0" } }
    },
    { authorization: `Bearer ${TOKEN}` }
  );
  assert.equal(init.status, 200);
  assert.match(await init.text(), /"name":"itglue-mcp"/);

  // ---- tool list ----
  let client = await connect();
  const { tools } = await client.listTools();
  console.error(`tools: ${tools.length}`);
  assert.equal(tools.length, 31);
  for (const tool of tools) {
    assert.ok(tool.name.startsWith("itglue_"), `${tool.name} prefix`);
    assert.ok(tool.description && tool.annotations, `${tool.name} needs description + annotations`);
  }

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return { ...result, text: (result.content as { text: string }[])[0]?.text ?? "" };
  };
  /** Calls a tool that must succeed and parses its JSON, inside or outside <itglue-data>. */
  const data = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await call(name, args);
    assert.ok(!result.isError, `${name}: ${result.text}`);
    return JSON.parse(/^<itglue-data>\n([\s\S]*)\n<\/itglue-data>/.exec(result.text)?.[1] ?? result.text);
  };

  /** The writes a call makes. */
  const writes = async (name: string, args: Record<string, unknown>) => {
    const before = stats.writes.length;
    const result = await call(name, args);
    return { result, sent: stats.writes.slice(before) };
  };

  // ---- organizations ----
  const status = await data("itglue_check_connection");
  assert.deepEqual([status.ok, status.organizations, status.passwordValues], [true, 60, false]);
  assert.equal((await data("itglue_search_organizations", { name: "Contoso" })).organizations[0].id, "100");
  assert.equal((await data("itglue_search_organizations", { name: "tomer 5" })).totalCount, 11, "must fall back to part of the name");
  assert.equal((await data("itglue_search_organizations", { page_size: 5, page_number: 2 })).organizations[0].id, "105");
  assert.match((await data("itglue_search_organizations"))._truncated, /of 50 items/);
  assert.equal((await data("itglue_get_organization", { id: "100" })).name, "Contoso");

  // ---- passwords stay hidden by default ----
  const found = await call("itglue_search_passwords", { organization_id: 100 });
  assert.match(found.text, /Domain admin/);
  const entry = await call("itglue_get_password", { id: 301 });
  assert.match(entry.text, /"username":"admin"/);
  assert.ok(stats.calls.at(-1)?.includes("show_password=false"));
  assert.equal((await call("itglue_get_password", { id: 301, show_password: true })).isError, true);
  const assets = await call("itglue_search_flexible_assets", { flexible_asset_type_id: 5 });
  assert.match(assets.text, /Office/);
  for (const result of [found, entry, assets]) assert.ok(!JSON.stringify(result).includes(SECRET), "password value leaked");

  // ---- documents ----
  const all = await data("itglue_search_documents", { organization_id: 100 });
  assert.equal(all.totalCount, 3);
  assert.equal(all.documents[0].content, undefined, "bodies must be left out of lists");
  const named = await data("itglue_search_documents", { organization_id: 100, name: "FIREWALL", page_size: 1, page_number: 2 });
  assert.deepEqual([named.totalCount, named.documents[0].id, named.hasMore], [2, "503", false]);
  assert.equal((await data("itglue_search_documents", { organization_id: 100, document_folder_id: 9 })).totalCount, 1);
  documents.acceptFolderFilters = false;
  const rootOnly = await data("itglue_search_documents", { organization_id: 100 });
  assert.equal(rootOnly.totalCount, 2);
  assert.match(rootOnly.notes[0], /outside folders/);
  assert.ok(stats.calls.some(c => c.includes("filter[document_folder_id][ne]=")), "must try the second folder filter");
  documents.acceptFolderFilters = true;

  const doc = await call("itglue_get_document", { id: 501 });
  assert.equal(doc.text.match(/<\/itglue-data>/g)?.length, 1, "document text can't close the data block");
  assert.match(doc.text, /Reboot/, "sections must be included");
  const card = doc._meta?.["itglue-mcp/document-card"] as { organization: string; sections: { heading: boolean; text: string }[] };
  assert.equal(card.organization, "Contoso");
  assert.deepEqual(card.sections[0], { heading: true, text: "Firewall & VPN" });
  const uri = (tools.find(t => t.name === "itglue_get_document")!._meta?.ui as { resourceUri: string }).resourceUri;
  const resource = await client.readResource({ uri });
  assert.match((resource.contents[0] as { text: string }).text, /itglue-mcp\/document-card/);

  assert.equal((await data("itglue_list_document_folders", { organization_id: 100, name: "net" })).folders[0].id, "9");
  assert.match((await call("itglue_list_document_folders", { organization_id: 101 })).text, /documentFolderId/);
  assert.equal((await data("itglue_list_attachments", { resource_type: "documents", resource_id: 501 })).attachments.length, 2);

  // ---- metrics ----
  await data("itglue_search_user_metrics", { start_date: "2026-08-01", end_date: "2026-08-08" });
  assert.ok(stats.calls.at(-1)?.includes("filter[date]=2026-08-01,2026-08-08"));
  assert.match((await call("itglue_search_user_metrics", { start_date: "2026-08-01", end_date: "2026-08-09" })).text, /at most 7 days/);
  assert.match((await call("itglue_search_user_metrics", { end_date: "2026-08-09" })).text, /needs a start_date/);

  // ---- prompts ----
  assert.equal((await client.listPrompts()).prompts.length, 3);
  const prompt = await client.getPrompt({ name: "runbook-check", arguments: { org_name: "Contoso" } });
  assert.match((prompt.messages[0].content as { text: string }).text, /Contoso/);

  // ---- writes ----
  const created = await writes("itglue_create_document", { organization_id: 100, name: "New", content: "<p>Hi</p>", document_folder_id: 9 });
  assert.deepEqual(created.sent, [
    {
      method: "POST",
      path: "/organizations/100/relationships/documents",
      body: { data: { type: "documents", attributes: { name: "New", document_folder_id: 9 } } }
    },
    {
      method: "POST",
      path: "/documents/900/relationships/sections",
      body: { data: { type: "document-sections", attributes: { resource_type: "Document::Text", content: "<p>Hi</p>" } } }
    }
  ]);
  const half = await call("itglue_create_document", { organization_id: 100, name: "New", content: "fail" });
  assert.match(half.text, /Document 900 was created.*Don't create the document again/);
  const cases: [string, Record<string, unknown>, string, string, unknown][] = [
    ["itglue_update_document", { document_id: 501, name: "B" }, "PATCH", "/documents/501", { type: "documents", attributes: { name: "B" } }],
    ["itglue_archive_document", { document_id: 501 }, "PATCH", "/documents/501", { type: "documents", attributes: { archived: true } }],
    ["itglue_unarchive_configuration", { configuration_id: 401 }, "PATCH", "/configurations/401", { type: "configurations", attributes: { archived: false } }],
    ["itglue_delete_document", { document_id: "501" }, "DELETE", "/documents", [{ type: "documents", attributes: { id: 501 } }]],
    ["itglue_update_document_section", { document_id: 501, section_id: 72, content: "x" }, "PATCH", "/documents/501/relationships/sections/72", { type: "document-sections", attributes: { content: "x" } }],
    ["itglue_update_location", { organization_id: 100, id: 1, city: "Leeds" }, "PATCH", "/organizations/100/relationships/locations/1", { type: "locations", attributes: { city: "Leeds" } }],
    ["itglue_create_attachment", { resource_type: "documents", resource_id: 501, file_name: "a.txt", content: "data:text/plain;base64,aGk=" }, "POST", "/documents/501/relationships/attachments", { type: "attachments", attributes: { attachment: { content: "aGk=", file_name: "a.txt" } } }]
  ];
  for (const [name, args, method, path, body] of cases) {
    const { result, sent } = await writes(name, args);
    assert.ok(!result.isError, `${name}: ${result.text}`);
    assert.deepEqual(sent, [{ method, path, body: { data: body } }], name);
  }
  assert.deepEqual((await writes("itglue_publish_document", { document_id: 501 })).sent, [
    { method: "PATCH", path: "/documents/501/publish", body: undefined }
  ]);
  const big = await writes("itglue_create_attachment", { resource_type: "documents", resource_id: 501, file_name: "a", content: "AAAA".repeat(500_000) });
  assert.equal(big.sent.length, 1, "a 2 MB attachment must fit");

  // ---- bad input never reaches the API ----
  const before = stats.calls.length;
  for (const [name, args] of [
    ["itglue_get_organization", { id: "../passwords/301" }],
    ["itglue_get_password", { id: "301?show_password=true" }],
    ["itglue_get_document", { id: 0 }],
    ["itglue_search_configurations", { psa_id: "1" }],
    ["itglue_search_configurations", { rmm_id: "1" }],
    ["itglue_create_attachment", { resource_type: "documents", resource_id: 501, file_name: "a", content: "not base64!" }],
    ["itglue_update_location", { organization_id: 100, id: 1 }]
  ] as const) {
    assert.equal((await call(name, args)).isError, true, name);
  }
  assert.equal(stats.calls.length, before);
  assert.equal((await call("itglue_get_location", { id: 1 })).isError, true, "redirects must not be followed");
  assert.match((await call("itglue_get_configuration", { id: 9 })).text, /404/);

  // ---- rate limits: a short wait is retried for reads only ----
  Object.assign(fail, { status: 429, times: 1, headers: { "retry-after": "1" } });
  await data("itglue_search_configurations");
  Object.assign(fail, { status: 429, times: 1, headers: { "retry-after": "30" } });
  const limited = await call("itglue_search_configurations");
  assert.match(limited.text, /Try again in 30 s/);
  assert.deepEqual(limited.structuredContent, { error_type: "rate_limited", retry_after_seconds: 30 });
  Object.assign(fail, { status: 429, times: 1, headers: { "retry-after": "1" } });
  const beforeWrite = stats.calls.length;
  assert.equal((await call("itglue_archive_document", { document_id: 501 })).isError, true);
  assert.equal(stats.calls.length, beforeWrite + 1, "writes must never be repeated");
  await client.close();
  await stop(server);

  // ---- read-only is the default and hides write tools; password values can be turned on ----
  server = await startServer({ READ_ONLY: "", ALLOW_PASSWORD_VALUES: "true" });
  client = await connect();
  const ro = await client.listTools();
  assert.equal(ro.tools.length, 17);
  assert.ok(ro.tools.every(t => t.annotations?.readOnlyHint), "READ_ONLY must hide write tools");
  assert.ok(!(await call("itglue_get_password", { id: 301 })).text.includes(SECRET), "the value must be asked for");
  assert.ok(!(await call("itglue_search_passwords")).text.includes(SECRET), "searches never return values");
  assert.equal((await data("itglue_get_password", { id: 301, show_password: true })).password, SECRET);
  const writeCount = stats.writes.length;
  await client.callTool({ name: "itglue_delete_document", arguments: { document_id: 501 } }).then(
    r => assert.equal(r.isError, true),
    () => undefined
  );
  assert.equal(stats.writes.length, writeCount, "write tools must be refused in read-only mode");
  await client.close();
  await stop(server);

  // ---- refuses to start without auth or with a wrong region ----
  await assert.rejects(startServer({ MCP_BEARER_TOKEN: "" }), /server exited 1/);
  await assert.rejects(startServer({ ITGLUE_API_URL: "", ITGLUE_REGION: "uk" }), /server exited 1/);

  console.error("Smoke test passed");
} finally {
  await stop(server);
  mock.close();
}
