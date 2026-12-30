# IT Glue MCP Server

[![CI](https://github.com/jcsdy/itglue-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/jcsdy/itglue-mcp/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-26-brightgreen.svg)](https://nodejs.org/)

**Give your AI assistant direct access to IT Glue.** Look up organizations and devices, read and write documents, search flexible assets, and find password entries through natural language.

This is a [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server that connects Claude (or any MCP-compatible client) to the [IT Glue API](https://api.itglue.com/developer/). It runs in Docker and is designed to be published with **Cloudflare Tunnel** behind **Cloudflare Access** (SSO), with a bearer token option for deployments that don't use Access.

> **Self-hosted, single tenant.** The IT Glue API key comes from an environment variable, and people sign in with Cloudflare Access or a bearer token. Clients never send IT Glue credentials themselves.

> **Read-only by default.** Out of the box, the server exposes only the 17 tools that read data. Set `READ_ONLY=false` to enable the 14 tools that create, change, archive and delete.

> **Password values are off by default.** The AI can see that a password entry exists, with its username and URL, but not the password. See [Passwords](#passwords).

## Table of Contents

- [Quick Start](#quick-start)
- [Prerequisites](#prerequisites)
- [Getting Your IT Glue API Key](#getting-your-it-glue-api-key)
- [Configuration (.env)](#configuration-env)
- [Docker Compose](#docker-compose)
- [Securing the Server](#securing-the-server)
  - [Cloudflare Tunnel + Access](#option-a-cloudflare-tunnel--access-sso-recommended)
  - [Bearer token](#option-b-bearer-token)
- [Connecting MCP Clients](#connecting-mcp-clients)
- [Tools](#tools)
- [Passwords](#passwords)
- [Documents](#documents)
- [Text From IT Glue](#text-from-it-glue)
- [Rate Limits](#rate-limits)
- [Development](#development)
- [Troubleshooting](#troubleshooting)

---

## Quick Start

No clone or build needed: the image is published to GitHub Container Registry.

```bash
# 1. Get the compose file and the .env template
mkdir itglue-mcp && cd itglue-mcp
curl -fsSLO https://raw.githubusercontent.com/jcsdy/itglue-mcp/main/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/jcsdy/itglue-mcp/main/.env.example -o .env

# 2. Configure
nano .env        # set ITGLUE_API_KEY, ITGLUE_REGION and an auth method (see below)

# 3. Start (using Cloudflare? Finish the Cloudflare steps first, see below)
docker compose up -d

# 4. Check it's running
curl http://127.0.0.1:8080/health
docker compose logs -f itglue-mcp
```

The MCP endpoint is `http://<host>:8080/mcp`. To publish it with Cloudflare Tunnel, keep the container stopped until you've finished the steps in [Securing the Server](#securing-the-server).

---

## Prerequisites

- **Docker** with the Compose plugin (`docker compose version` should work)
- An **IT Glue** account with the Administrator role, to create an API key; see [Getting Your IT Glue API Key](#getting-your-it-glue-api-key).
- One of:
  - a **Cloudflare** account with a domain, for Cloudflare Tunnel + Access (recommended), or
  - a **bearer token** you generate yourself (`openssl rand -hex 32`)
- Node.js 26 only if you want to build or run without Docker

---

## Getting Your IT Glue API Key

1. Sign in to IT Glue as an Administrator and go to **Admin → Settings**.
2. Click **Custom API Keys → Create API Key**.
3. Enter a name, e.g. `itglue-mcp`. Leave **Password Access** off unless you want the server to read passwords.
4. Click **Generate API Key** and copy it into `ITGLUE_API_KEY`.
5. Set `ITGLUE_REGION` to where your account is hosted: `us`, `eu` or `au`.

Things to know:

- **Copy the key straight away.** You can't see it again after it's generated.
- **Everyone who can use the server gets what the key can reach**, across all organizations. IT Glue's own user permissions don't apply to them, so choose who can sign in with that in mind.
- **Use a separate key** for this server, so you can revoke it without affecting anything else.

---

## Configuration (.env)

Docker Compose reads `.env` from the same folder as `docker-compose.yml` and passes the values to the container. Start from the template ([`.env.example`](.env.example)) and edit it.

### Required

| Variable | Description |
|---|---|
| `ITGLUE_API_KEY` | IT Glue API key |
| `ITGLUE_REGION` | `us`, `eu` or `au`. Defaults to `us`. |
| **At least one auth method:** | |
| `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD` | Cloudflare Access: your team domain (e.g. `acme.cloudflareaccess.com`) and the Access application's AUD tag. |
| `MCP_BEARER_TOKEN` | Static bearer token(s), comma-separated. |

The HTTP server **refuses to start** with no auth method configured, unless you set `ALLOW_UNAUTHENTICATED=true` (only for a port reachable solely from a trusted network).

### Optional

| Variable | Default | Description |
|---|---|---|
| `READ_ONLY` | `true` | Set to `false` to enable creating, changing, archiving and deleting |
| `ALLOW_PASSWORD_VALUES` | `false` | Set to `true` to let the AI read actual passwords; see [Passwords](#passwords) |
| `ALLOWED_HOSTS` | any | Host-header allowlist (DNS-rebinding protection), e.g. your public hostname plus `localhost` |
| `CLOUDFLARE_TUNNEL_TOKEN` | — | Needed only for the bundled `cloudflared` service (`--profile tunnel`) |
| `ITGLUE_API_URL` | from the region | API base URL, to override `ITGLUE_REGION` |
| `ITGLUE_REQUEST_TIMEOUT_MS` | `60000` | IT Glue request timeout |
| `ITGLUE_UNTRUSTED_MARKERS` | `on` | `off` stops marking IT Glue text as data; see [Text From IT Glue](#text-from-it-glue) |
| `CHARACTER_LIMIT` | `50000` | Maximum characters per tool result |
| `MCP_BRAND_NAME`, `MCP_BRAND_LOGO_URL`, `MCP_BRAND_PRIMARY_COLOR`, `MCP_BRAND_ACCENT_COLOR`, `MCP_BRAND_BG`, `MCP_BRAND_TEXT` | — | Name, logo and colours for the document card |
| `MCP_PATH` | `/mcp` | MCP endpoint path |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` (JSON logs on stderr) |
| `TRANSPORT` / `HOST` / `PORT` | `http` / `0.0.0.0` / `8080` | Set by the Docker image; change only when running outside Docker |
| `ALLOW_UNAUTHENTICATED` | `false` | Allow HTTP with no inbound auth |

The compose file passes through the required settings plus `READ_ONLY`, `ALLOW_PASSWORD_VALUES`, `ALLOWED_HOSTS` and `LOG_LEVEL`. To use any other setting from this table, add it under `environment:` in `docker-compose.yml`, e.g. `CHARACTER_LIMIT: ${CHARACTER_LIMIT:-50000}`.

### Example `.env`

```bash
# --- IT Glue ---
ITGLUE_API_KEY=ITG.paste-api-key
ITGLUE_REGION=us

# --- Auth: Cloudflare Access (recommended) ---
CF_ACCESS_TEAM_DOMAIN=acme.cloudflareaccess.com
CF_ACCESS_AUD=4714c1358e65fe4b408ad6d432a5f878f08194bdb4752441fd56faefa9b2b6f2

# --- Auth: bearer token (optional, or instead of Cloudflare Access) ---
MCP_BEARER_TOKEN=

# --- Server ---
ALLOWED_HOSTS=itglue-mcp.example.com,localhost,127.0.0.1,itglue-mcp
READ_ONLY=true
ALLOW_PASSWORD_VALUES=false

# --- Cloudflare Tunnel (only with --profile tunnel) ---
CLOUDFLARE_TUNNEL_TOKEN=eyJhIjoi...
```

> Never commit `.env`; it's already in `.gitignore`.

---

## Docker Compose

```yaml
services:
  itglue-mcp:
    container_name: itglue-mcp
    image: ghcr.io/jcsdy/itglue-mcp:latest
    restart: unless-stopped
    ports:
      - 8080:8080
    environment:
      ITGLUE_API_KEY: ${ITGLUE_API_KEY}
      ITGLUE_REGION: ${ITGLUE_REGION:-us}
      CF_ACCESS_TEAM_DOMAIN: ${CF_ACCESS_TEAM_DOMAIN:-}
      CF_ACCESS_AUD: ${CF_ACCESS_AUD:-}
      MCP_BEARER_TOKEN: ${MCP_BEARER_TOKEN:-}
      READ_ONLY: ${READ_ONLY:-true}
      ALLOW_PASSWORD_VALUES: ${ALLOW_PASSWORD_VALUES:-false}
      ALLOWED_HOSTS: ${ALLOWED_HOSTS:-}
      LOG_LEVEL: ${LOG_LEVEL:-info}
```

The full [`docker-compose.yml`](docker-compose.yml) also has an optional `cloudflared` service, which only starts with `--profile tunnel`.

| | |
|---|---|
| **Image** | `ghcr.io/jcsdy/itglue-mcp`, Node 26 Alpine, for `linux/amd64` and `linux/arm64` |
| **Port** | `8080` (MCP endpoint `/mcp`, health check `/health`) |
| **Volume** | None needed: the server keeps no state on disk |

### Image tags

| Tag | Contents |
|---|---|
| `latest` | Latest build of `main` |
| `1.0.0`, `1.0`, `1` | Releases (pin one of these in production, e.g. `image: ghcr.io/jcsdy/itglue-mcp:1.0.0`) |
| `sha-<commit>` | A specific commit |

### Start and stop

```bash
docker compose up -d                       # server only
docker compose --profile tunnel up -d      # server + Cloudflare Tunnel

docker compose ps                          # status and health
docker compose logs -f itglue-mcp        # follow server logs
docker compose up -d                       # apply changes after editing .env
docker compose down                        # stop
```

### Updating

```bash
docker compose pull
docker compose up -d
```

### Building the image yourself

To run your own changes instead of the published image:

```bash
git clone https://github.com/jcsdy/itglue-mcp.git
cd itglue-mcp
cp .env.example .env       # then edit
docker build -t ghcr.io/jcsdy/itglue-mcp:latest .
docker compose up -d
```

Compose uses the image you just built because it has the same name. Run `docker compose pull` later to go back to the published one.

### Without Compose

```bash
docker run -d \
  --name itglue-mcp \
  --env-file .env \
  -p 8080:8080 \
  --restart unless-stopped \
  ghcr.io/jcsdy/itglue-mcp:latest
```

---

## Securing the Server

A request is accepted if **any** auth method you've turned on accepts it. The IT Glue API key never comes from the client: every request uses `ITGLUE_API_KEY` from `.env`.

### Option A: Cloudflare Tunnel + Access (SSO). Recommended.

Cloudflare Tunnel publishes the server without opening any ports. Cloudflare Access puts your SSO login in front of it, and its **Managed OAuth** feature lets Claude complete that login. The server itself has no login page: it checks the signed token (`Cf-Access-Jwt-Assertion`) that Access adds to every request, so anything that bypasses Cloudflare is rejected.

> **Keep the Docker container stopped until step 5.** The tunnel route goes live before the Access policy exists, so starting the container last means the server is never reachable without protection. If it's already running, stop it with `docker compose down`.

All of these steps are in the [Cloudflare dashboard](https://dash.cloudflare.com/). Replace `example.com` with your own domain.

#### 1. Add a tunnel route

1. Go to **Networking → Tunnels** and open your tunnel. If you don't have one, click **Create Tunnel** first.
2. Open the **Routes** tab and click **Add route**.
3. Choose **Published application**.
4. Fill in the route and save it:

| Setting | Value |
|---|---|
| **Subdomain** | `itglue-mcp` |
| **Domain** | Your domain, e.g. `example.com` |
| **Path** | Leave empty |
| **Service URL** | `http://<docker-host-ip>:8080` |

The port is the left-hand number under `ports:` in `docker-compose.yml`. If you run several MCP servers on one host, give each its own, e.g. `8083:8080`, and use that port here.

<details>
<summary>Using the bundled <code>cloudflared</code> container instead</summary>

If you don't already run `cloudflared` somewhere, the compose file includes one. Copy the tunnel token (the long `eyJ...` string in the tunnel's install command) into `CLOUDFLARE_TUNNEL_TOKEN` in your `.env`, and set the **Service URL** to `http://itglue-mcp:8080`.

</details>

#### 2. Add the MCP server

1. Go to **Zero Trust → Access controls → MCP Portals**, open the **MCP servers** tab and click **Add MCP server**.
2. Fill in the form:

| Setting | Value |
|---|---|
| **Server name** | e.g. `IT Glue MCP` |
| **HTTP URL** | `https://itglue-mcp.example.com/mcp` (with `/mcp` on the end) |
| **Server ID** | `itglue-mcp` |
| **Authentication type** | **OAuth** |
| **OAuth credentials** | **Automatic (recommended)** |
| **Protect this server with Managed OAuth** | On |
| **Access policies** | Add an existing **Allow** policy, or click **Create new policy**, for your SSO group or email domain. Only these people will be able to use the connector. |

3. Click **Save and connect server**.
4. The **Managed OAuth configuration** screen shows the **Application audience (AUD)** and **Team domain**. Copy both; you need them in step 4.
5. Click **Verify and connect**. When the `cloudflareaccess.com` sign-in page appears, press your browser's **Back** button. The container is still stopped, so the connection can't finish, but the MCP server is still created.

#### 3. Update the Access application

Adding the MCP server also creates an Access application with the same name. Don't create a second one for this hostname.

1. Go to **Zero Trust → Access controls → Applications** and open the new application, e.g. `IT Glue MCP`.
2. On **Application details**, under **Authentication**, choose your identity provider in **Choose available identity providers for this application**.
3. Open the **Additional settings** tab and find **Managed OAuth**.
4. Turn on **Allow localhost clients** and **Allow loopback clients** (needed for Claude Code and other local tools).
5. Under **Allowed redirect URIs**, keep the existing entries and use **Add URI** to add both of these:

   ```text
   https://claude.ai/api/mcp/auth_callback
   https://claude.com/api/mcp/auth_callback
   ```

6. Save the application.

**Grant session duration** sets how long Claude stays connected before you sign in again. The default, **Same as session duration**, follows the application's session duration (e.g. 24 hours). Set it longer, e.g. `168h` (7 days), to sign in less often.

#### 4. Add the Access details to `.env`

Use the values you copied in step 2:

```bash
CF_ACCESS_TEAM_DOMAIN=yourteam.cloudflareaccess.com
CF_ACCESS_AUD=<the Application audience (AUD)>
ALLOWED_HOSTS=itglue-mcp.example.com,localhost,127.0.0.1
```

Keep `127.0.0.1` in `ALLOWED_HOSTS`: Docker's health check uses it.

#### 5. Start the container

Now that the hostname is protected, start the server:

```bash
docker compose up -d
docker compose logs -f itglue-mcp
```

If you use the bundled `cloudflared`, start both with `docker compose --profile tunnel up -d` instead.

Then [add the connector in Claude](#claude-claudeai-desktop-mobile).

Cloudflare's **MCP servers** list may show an error for this server because it was offline when you added it. To clear it, open the server's **⋯** menu, choose **Re-authenticate server** and sign in.

### Option B: bearer token

For deployments without Cloudflare Access, such as a private network, another reverse proxy, or scripts:

```bash
openssl rand -hex 32      # put the result in MCP_BEARER_TOKEN
```

Clients send `Authorization: Bearer <token>`. To rotate without downtime, list the old and new tokens comma-separated, move clients over, then remove the old one.

You can turn on both options, e.g. staff sign in with SSO through Access while an automation uses a bearer token. In that case the Access application must also let the automation through, for example with a service-token policy.

---

## Connecting MCP Clients

### Claude (claude.ai, desktop, mobile)

1. In Claude, go to **Settings → Connectors → Add custom connector**.
2. Enter a name, e.g. `IT Glue`, and the URL `https://itglue-mcp.example.com/mcp` (with `/mcp` on the end). Leave **Advanced settings** empty.
3. Click **Add**, then **Connect**. Claude opens your Cloudflare Access login; sign in with SSO.
4. Once connected, ask Claude to run `itglue_check_connection` to confirm the IT Glue side works.

claude.ai connectors support OAuth only, so they need [Option A](#option-a-cloudflare-tunnel--access-sso-recommended). On a Team or Enterprise plan, an owner may need to add the connector for the organisation first.

### Claude Code

```bash
# Behind Cloudflare Access (OAuth sign-in in the browser)
claude mcp add --transport http itglue https://itglue-mcp.example.com/mcp

# With a bearer token
claude mcp add --transport http itglue https://itglue-mcp.example.com/mcp \
  --header "Authorization: Bearer <token>"
```

### Local stdio (Claude Desktop config, no Docker networking)

```json
{
  "mcpServers": {
    "itglue": {
      "command": "node",
      "args": ["/path/to/itglue-mcp/dist/index.js"],
      "env": {
        "TRANSPORT": "stdio",
        "ITGLUE_API_KEY": "your-api-key",
        "ITGLUE_REGION": "us"
      }
    }
  }
}
```

stdio needs no inbound auth: only the local client can reach it.

---

## Tools

Read tools are always available. Write tools change IT Glue, and only appear when `READ_ONLY=false`.

| Area | Read | Write |
|---|---|---|
| Connection | `itglue_check_connection` | – |
| Organizations | `itglue_search_organizations`, `itglue_get_organization` | – |
| Configurations | `itglue_search_configurations`, `itglue_get_configuration` | `itglue_archive_configuration`, `itglue_unarchive_configuration` |
| Locations | `itglue_search_locations`, `itglue_get_location` | `itglue_create_location`, `itglue_update_location` |
| Documents | `itglue_search_documents`, `itglue_get_document`, `itglue_list_document_folders` | `itglue_create_document`, `itglue_update_document`, `itglue_publish_document`, `itglue_archive_document`, `itglue_unarchive_document`, `itglue_delete_document` |
| Document sections | `itglue_list_document_sections` | `itglue_create_document_section`, `itglue_update_document_section`, `itglue_delete_document_section` |
| Attachments | `itglue_list_attachments` | `itglue_create_attachment` |
| Flexible assets | `itglue_list_flexible_asset_types`, `itglue_search_flexible_assets` | – |
| Passwords | `itglue_search_passwords`, `itglue_get_password` | – |
| User activity | `itglue_search_user_metrics` | – |

Every tool carries MCP annotations, so clients can require approval for anything that isn't read-only. `itglue_delete_document` and `itglue_delete_document_section` can't be undone, so keep approval on for them.

In apps that support MCP Apps, `itglue_get_document` shows the document as a card with a short preview.

The server also offers three ready-made prompts: `documentation-check`, `runbook-check` and `password-age-check`.

### Example prompts

- "Which servers do we have documented for Contoso, and which have no runbook?"
- "Find the firewall runbook for Contoso and summarise the failover steps."
- "What's the address and phone number of Contoso's Leeds office?"
- "Which of Contoso's admin passwords haven't changed in over a year?"

---

## Passwords

By default the AI never sees password values:

- Searches return an entry's details, such as its name, username, URL and when it last changed.
- The server asks IT Glue to leave the password out, and drops it if it arrives anyway.
- In every other result, fields whose name ends in something like `password` or `secret` are replaced with `[hidden]`. That covers a "Wi-Fi password" field on a flexible asset, for example.

**What this can't catch:** a password someone typed into a document, a notes field or an attachment. Those are ordinary text to IT Glue, so the AI can read them.

To let the AI fetch passwords, you need both:

1. `ALLOW_PASSWORD_VALUES=true` in `.env`
2. **Password Access** turned on for the API key in IT Glue

`itglue_get_password` then returns one password at a time, only when called with `show_password: true`. Searches still never return passwords, but password fields in other results are no longer hidden. Anyone who can sign in to the server can then get any password the key can read, and each one becomes part of the conversation, so limit who has access first.

---

## Documents

- **Publishing:** changes to a document's sections only become visible after `itglue_publish_document`.
- **Folders:** IT Glue lets the API choose a folder when a document is created, but not move it later. Listing folders isn't available on every IT Glue account yet. If yours doesn't have it, use the `documentFolderId` shown on a document that's already in the folder.
- **Pictures:** attach the image to the document with `itglue_create_attachment`, then use the returned `downloadUrl` in an `<img src>`. IT Glue silently drops inline SVG and rejects `data:` images.

---

## Text From IT Glue

Documents, notes and file names often contain text pasted from customer emails, vendor scripts or devices. Someone could write such text to look like instructions to the AI. The server wraps results in `<itglue-data>` tags with a reminder to treat them as data.

This makes such an attack less likely to work, but it's no guarantee. What really limits the damage is keeping `READ_ONLY=true`, leaving password values off, and requiring approval for write tools.

---

## Rate Limits

IT Glue allows **3,000 requests** in any 5 minutes. If it asks the server to wait 10 seconds or less, a read is retried once. Otherwise the tool returns a structured error with `retry_after_seconds`, telling the model how long to wait. Writes are never repeated automatically, so nothing gets created twice.

Searching documents by name reads the organization's document list, up to 5,000 documents, because IT Glue's own filter doesn't find part of a name. Organizations work the same way when there's no exact match.

---

## Development

```bash
git clone https://github.com/jcsdy/itglue-mcp.git
cd itglue-mcp
npm install
```

```bash
npm run build     # compile TypeScript to dist/
npm run smoke     # run the built server against a mock IT Glue API (auth, rate limits, tools)
npm run dev       # watch mode (set the env vars first)
npm start         # run dist/index.js
npm run build:ui  # rebuild the document card after changing ui/
```

### Publishing a release

The [Publish Docker image](.github/workflows/docker-publish.yml) workflow builds and pushes the image on every push to `main` (`latest`) and on every version tag:

```bash
git tag v1.0.0
git push origin v1.0.0     # publishes 1.0.0, 1.0 and 1
```

**First publish only:** GitHub creates the package as private. To let `docker compose pull` work without logging in, open the package on GitHub (your profile → **Packages** → `itglue-mcp`) → **Package settings** → **Change visibility** → **Public**.

### Project structure

```
itglue-mcp/
├── src/
│   ├── index.ts              # Entry point: server factory, HTTP/stdio transport
│   ├── config.ts             # Environment configuration
│   ├── auth.ts               # Cloudflare Access JWT + bearer token middleware
│   ├── log.ts                # JSON logger (stderr)
│   ├── documentCard.ts       # Data and branding for the document card
│   ├── passwordValues.ts     # Hides password values unless turned on
│   ├── prompts.ts            # Ready-made prompts
│   ├── untrustedContent.ts   # Marks text from IT Glue as data
│   ├── itglue/
│   │   └── client.ts         # IT Glue API client: requests, paging, rate limits
│   └── tools/                # One file per API area
├── scripts/
│   ├── smoke.ts              # End-to-end self-test
│   └── mock-itglue.ts        # Mock IT Glue API used by the self-test
├── ui/                       # Document card MCP App (built into src/generated)
├── Dockerfile                # Node 26 Alpine, non-root, healthcheck
├── docker-compose.yml        # Pulls the published image; optional cloudflared
└── .env.example              # Configuration template
```

Built with the MCP TypeScript SDK v2 (`@modelcontextprotocol/server`), Express, Zod 4 and `jose`.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `docker compose up` says the image is denied or not found | The package hasn't been published yet, or is still private. See the first-publish steps in [Publishing a release](#publishing-a-release), or build it yourself. |
| Container exits with "Refusing to start the HTTP server without authentication" | Set `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD` and/or `MCP_BEARER_TOKEN` in `.env`. |
| Container exits with "ITGLUE_REGION must be one of" | Set it to `us`, `eu` or `au`. |
| Tools say credentials are missing, or `/health` shows `"itglueConfigured": false` | Set `ITGLUE_API_KEY`, then `docker compose up -d`. |
| "IT Glue rejected the API key" | Wrong key, a revoked key, or the wrong `ITGLUE_REGION`. |
| Tool calls fail with 403 | The key doesn't allow that action, or IT Glue only allows certain IP addresses. |
| Passwords are missing or show `[hidden]` | Password values are off by default. See [Passwords](#passwords). |
| "Couldn't list folders" | Your IT Glue account may not offer folders to API keys yet. See [Documents](#documents). |
| Write tools are missing | `READ_ONLY` defaults to `true`. Set `READ_ONLY=false` and restart. |
| HTTP 429, or "blocked this server's IP" | See [Rate Limits](#rate-limits). |
| Claude's sign-in fails with a redirect URI error | Add both Claude callback URLs to **Allowed redirect URIs** in the Access application's Managed OAuth settings. |
| Sign-in works but every tool call gets 401 | `CF_ACCESS_AUD` doesn't match the application's AUD, or `CF_ACCESS_TEAM_DOMAIN` isn't your team domain. The logs show "Rejected Cloudflare Access JWT". |
| Container shows `unhealthy` | `ALLOWED_HOSTS` is set but doesn't include `127.0.0.1`. |
| 403 "Invalid Host" | Add the hostname in the error to `ALLOWED_HOSTS`. |
| Check auth end to end | Ask the assistant to run `itglue_check_connection`. |

## License

Apache License 2.0. See [LICENSE](LICENSE).
