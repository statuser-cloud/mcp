# Statuser MCP Server

[![npm version](https://img.shields.io/npm/v/%40statuser%2Fmcp.svg)](https://www.npmjs.com/package/@statuser/mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![MCP](https://img.shields.io/badge/MCP-compatible-1f6feb.svg)](https://modelcontextprotocol.io)
[![Glama](https://img.shields.io/badge/Glama-MCP_Server-blue)](https://glama.ai/mcp/servers/statuser-cloud/mcp)

[Русский](README.md) | English

Official Model Context Protocol (MCP) server for [Statuser](https://statuser.cloud) — website, API, and server uptime monitoring. Connect your AI client (Claude Code, Cursor, VS Code, Windsurf, Claude Desktop, Zed, or any MCP-compatible client) to monitor servers, inspect incidents, publish status page updates, and configure notifications. Powered by the [Statuser public API](https://statuser.cloud/api-reference) with API key authentication.

You can connect in two ways, with nearly identical tools (local file attachments via `incident_comment_upload_file` and `attached_local_files` are only available in local `stdio` mode):

- **Hosted endpoint** at `https://mcp.statuser.cloud` — zero local installation; your client sends your API key in the `Authorization` header.
- **Locally** via `npx -y @statuser/mcp` — runs over `stdio` on your machine (requires Node.js).

## What's Inside

- **Monitoring.** List servers, inspect statuses, check history graphs, heartbeat events, and DNS record change history; create or update servers, pause checks, manage maintenance windows to suppress alerts, and send test notifications.
- **Incidents.** Detailed incident view with per-location timings, screenshot, replay, `ping`/`nmap`/`mtr`/`traceroute`, AI summary, PDF report download, and incident comments with attachments.
- **Status pages.** Create and configure status pages, manage server groups, custom domains, subscribers, incident reports, and planned maintenance timelines.
- **Notifications.** Notification rules across channels (email, Telegram, MAX, Slack, Discord, Mattermost, Rocket.Chat, Pachca), webhooks, email channels, and voice alert phone numbers.
- **Account & projects.** Profile, current plan and limits, holiday mode, 2FA info, Telegram/MAX links, activity log, and project management.

> [!NOTE]
> The MCP server calls the API on behalf of the account owning the key. Plan limits and feature gates apply (for example, AI summaries and custom domains require a paid plan). Check capabilities with `current_plan_get`.

## Table of Contents

- [Quick Start](#quick-start)
- [Connect via URL (Hosted)](#connect-via-url-hosted)
- [Run Locally via npx](#run-locally-via-npx)
- [Configuration](#configuration)
- [Toolsets](#toolsets)
- [Write Protection](#write-protection)
- [Tools](#tools)
- [Example Prompts](#example-prompts)
- [Troubleshooting](#troubleshooting)
- [Compatibility](#compatibility)
- [See Also](#see-also)
- [License](#license)

## Quick Start

1. Create an API key in the [Statuser dashboard](https://statuser.cloud/my/account/api-keys).
2. Add the server to your MCP client. The simplest option is the hosted URL `https://mcp.statuser.cloud` with `Authorization: Bearer your_api_key` — see [configs below](#connect-via-url-hosted).
3. Restart your client if needed. Tools appear under `statuser`.

If your client only supports local MCP servers (such as Claude Desktop), use [local execution via npx](#run-locally-via-npx).

## Connect via URL (Hosted)

| Setting   | Value                                      |
| --------- | ------------------------------------------ |
| URL       | `https://mcp.statuser.cloud`               |
| Transport | Streamable HTTP                            |
| Auth      | header `Authorization: Bearer your_api_key` |

### Claude Code

```bash
claude mcp add --transport http statuser https://mcp.statuser.cloud --header "Authorization: Bearer your_api_key"
```

Use `--scope user` to enable it across all projects, or `--scope project` to write `.mcp.json` in the current repo. Never commit files containing API keys.

### Cursor

Add to `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project):

```json
{
  "mcpServers": {
    "statuser": {
      "url": "https://mcp.statuser.cloud",
      "headers": {
        "Authorization": "Bearer your_api_key"
      }
    }
  }
}
```

### VS Code

In `.vscode/mcp.json` (VS Code prompts for the key at connection time without storing it in the file):

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "statuser_api_key",
      "description": "Statuser API key (https://statuser.cloud/my/account/api-keys)",
      "password": true
    }
  ],
  "servers": {
    "statuser": {
      "type": "http",
      "url": "https://mcp.statuser.cloud",
      "headers": {
        "Authorization": "Bearer ${input:statuser_api_key}"
      }
    }
  }
}
```

### Windsurf (Devin Desktop)

In `mcp_config.json` (`~/.config/devin/mcp_config.json` on Unix, `%APPDATA%\devin\mcp_config.json` on Windows). Note the field name is `serverUrl`, not `url`:

```json
{
  "mcpServers": {
    "statuser": {
      "serverUrl": "https://mcp.statuser.cloud",
      "headers": {
        "Authorization": "Bearer your_api_key"
      }
    }
  }
}
```

### Other clients

Any client supporting Streamable HTTP and custom headers works with the URL and header above. Legacy SSE transport is not supported.

The server is published in the [official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=statuser) as `io.github.statuser-cloud/mcp` so registry-aware clients can discover it automatically.

### Good to know

- **OAuth-only connectors cannot pass a static Bearer header yet.** ChatGPT and custom web connectors in Claude Desktop / `claude.ai` do not accept custom API key headers; for Claude Desktop, use [local stdio mode](#claude-desktop).
- **Filter toolsets** via query parameter: `https://mcp.statuser.cloud/?toolsets=monitors,incidents`. Valid values are in the [Toolsets table](#toolsets).
- **Write confirmation:** pass `confirm: true` on write/destructive tool calls (`STATUSER_ALLOW_WRITE` does not apply to the hosted endpoint). See [Write Protection](#write-protection).
- **Local files are unavailable remotely:** `incident_comment_upload_file` and the `attached_local_files` parameter on `incident_comment_create` are only registered in local `stdio` mode; attaching already-uploaded URLs works everywhere.
- **Rate limits** match the API and count per key (not per IP). After 30 invalid-key requests within 10 minutes, the client IP receives `429` until the window resets.
- **Key handling:** requests forward directly to the Statuser API; the MCP server never logs or stores keys, and every action is recorded in the account [activity log](https://statuser.cloud/my/account/activity) attributed to that key.

## Run Locally via npx

Run with `npx -y @statuser/mcp` — no global install or Docker needed (requires Node.js **22.19.0** or newer, required by `undici`). Only `STATUSER_API_KEY` is required.

### One-click install

For clients with MCP deeplink support:

[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install-0098FF?style=for-the-badge&logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22statuser%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40statuser/mcp%22%5D%2C%22inputs%22%3A%5B%7B%22id%22%3A%22statuser_api_key%22%2C%22type%22%3A%22promptString%22%2C%22password%22%3Atrue%2C%22description%22%3A%22Statuser%20API%20key%20%28https%3A//statuser.cloud/my/account/api-keys%29%22%7D%5D%2C%22env%22%3A%7B%22STATUSER_API_KEY%22%3A%22%24%7Binput%3Astatuser_api_key%7D%22%7D%7D)
[![Install in VS Code Insiders](https://img.shields.io/badge/VS_Code_Insiders-Install-24bfa5?style=for-the-badge&logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect?url=vscode-insiders:mcp/install?%7B%22name%22%3A%22statuser%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40statuser/mcp%22%5D%2C%22inputs%22%3A%5B%7B%22id%22%3A%22statuser_api_key%22%2C%22type%22%3A%22promptString%22%2C%22password%22%3Atrue%2C%22description%22%3A%22Statuser%20API%20key%20%28https%3A//statuser.cloud/my/account/api-keys%29%22%7D%5D%2C%22env%22%3A%7B%22STATUSER_API_KEY%22%3A%22%24%7Binput%3Astatuser_api_key%7D%22%7D%7D)
[![Install in Cursor](https://img.shields.io/badge/Cursor-Install-000000?style=for-the-badge&logo=cursor&logoColor=white)](https://cursor.com/install-mcp?name=statuser&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBzdGF0dXNlci9tY3AiXSwiZW52Ijp7IlNUQVRVU0VSX0FQSV9LRVkiOiJBUElfS0VZX0hFUkUifX0)

Create an API key in the [Statuser dashboard](https://statuser.cloud/my/account/api-keys) first. The Cursor link pre-fills `API_KEY_HERE` — replace it with your key in the Cursor modal.

### Claude Desktop

Open `Settings → Developer → Edit Config` and add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "statuser": {
      "command": "npx",
      "args": ["-y", "@statuser/mcp"],
      "env": {
        "STATUSER_API_KEY": "your_api_key"
      }
    }
  }
}
```

Quit Claude Desktop completely (`Cmd/Ctrl + Q`) and reopen it for config changes to take effect.

### Claude Code

Create `.mcp.json` in your project root referencing an environment variable (never commit literal API keys):

```json
{
  "mcpServers": {
    "statuser": {
      "command": "npx",
      "args": ["-y", "@statuser/mcp"],
      "env": {
        "STATUSER_API_KEY": "${STATUSER_API_KEY}"
      }
    }
  }
}
```

Or install into your user scope from an already-exported env var (avoiding literal secrets in shell history):

```bash
claude mcp add --scope user statuser --env STATUSER_API_KEY="${STATUSER_API_KEY}" -- npx -y @statuser/mcp
```

### Cursor

Manual setup (`Settings → MCP → Add new server`):

```json
{
  "mcpServers": {
    "statuser": {
      "command": "npx",
      "args": ["-y", "@statuser/mcp"],
      "env": {
        "STATUSER_API_KEY": "your_api_key"
      }
    }
  }
}
```

### VS Code (GitHub Copilot Chat & MCP extensions)

Manual setup in `.vscode/mcp.json`:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "statuser_api_key",
      "description": "Statuser API key (https://statuser.cloud/my/account/api-keys)",
      "password": true
    }
  ],
  "servers": {
    "statuser": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@statuser/mcp"],
      "env": {
        "STATUSER_API_KEY": "${input:statuser_api_key}"
      }
    }
  }
}
```

<details>
<summary>Windsurf, Zed, and other MCP clients</summary>

Every MCP client uses the same stdio launch command:

- `command`: `npx`
- `args`: `["-y", "@statuser/mcp"]`
- `env.STATUSER_API_KEY`: your API key

The config container key varies by client (`mcpServers`, `mcp.servers`, `experimental.mcp`, etc.).

</details>

## Configuration

| Variable               | Required | Default                      | Description                                                                                                                |
| ---------------------- | -------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `STATUSER_API_KEY`     | yes      | —                            | API key from [statuser.cloud/my/account/api-keys](https://statuser.cloud/my/account/api-keys). Required to start.          |
| `STATUSER_ALLOW_WRITE` | no       | `0`                          | Set to `1`, `true`, or `on` to allow write/destructive tools without `confirm: true` (local stdio mode only).              |
| `STATUSER_TOOLSETS`    | no       | `all`                        | Comma-separated list of enabled [toolsets](#toolsets). `all` loads every toolset.                                          |
| `STATUSER_API_URL`     | no       | `https://api.statuser.cloud` | Alternative API base URL (for proxying or staging).                                                                        |

## Toolsets

Over 100 tools are organized into **8** logical toolsets. All are enabled by default; filter them with `STATUSER_TOOLSETS` locally or `?toolsets=` in the hosted URL to keep the LLM context smaller and sharper.

| Toolset               | Scope                                                                                         | Example tools                                                                                                                   |
| --------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `account`             | Profile, plan & limits, call balance, holiday mode, 2FA, Telegram & MAX links, activity log   | `account_get`, `current_plan_get`, `call_balance_get`, `activity_log_list`, `holiday_mode_set`, `telegram_linked_list`, `max_get_link` |
| `projects`            | Account projects (isolated groups of servers, status pages, rules, and voice call settings)   | `project_list`, `project_create`, `project_delete`, `project_channel_list`, `project_channel_set`, `project_voice_calls_update` |
| `monitors`            | Servers, check history, maintenance windows, heartbeat events/pings, DNS history, scenarios   | `monitor_list`, `monitor_create`, `monitor_pause`, `maintenance_window_create`, `monitor_get_checks`                            |
| `incidents`           | Incidents, event timelines, AI summaries, PDF reports, deletion                               | `incident_list`, `incident_get`, `incident_get_events`, `incident_generate_ai_summary`, `incident_get_report_pdf`, `incident_delete` |
| `incident-comments`   | Incident comments and attachments                                                             | `incident_comment_create`, `incident_comment_upload_file`, `incident_comment_delete`                                            |
| `status-pages`        | Status pages, groups, servers, custom domains, slug checks, subscribers                       | `status_page_list`, `status_page_create`, `status_page_set_groups`, `status_page_subscriber_list`                               |
| `status-page-reports` | Public incident reports and planned maintenance with update timelines                         | `status_page_incident_report_publish`, `status_page_maintenance_schedule`, `..._update_add`                                     |
| `notifications`       | Notification rules, webhooks, email channels, voice alert phones                              | `notification_rule_set`, `webhook_create`, `notification_email_add`, `notification_phone_test`                                  |

Examples:

```jsonc
// only monitors and incidents
"env": { "STATUSER_API_KEY": "...", "STATUSER_TOOLSETS": "monitors,incidents" }

// explicitly all toolsets
"env": { "STATUSER_API_KEY": "...", "STATUSER_TOOLSETS": "all" }
```

Via hosted URL: `https://mcp.statuser.cloud/?toolsets=monitors,incidents`.

If an unknown toolset name is provided, the server refuses to start and lists valid names.

## Write Protection

A Statuser API key grants full access to the account, so write and destructive tools are blocked by default unless explicitly authorized.

> [!IMPORTANT]
> Read-only tools (`*_list`, `*_get`, `monitor_get_checks`, `incident_get_report_pdf`, etc.) always work without confirmation.

When a protected tool is called without confirmation, the server returns a clear message explaining two ways to proceed:

1. **Allow globally in local config:** set `"STATUSER_ALLOW_WRITE": "1"` in `env` (best combined with a scoped `STATUSER_TOOLSETS`).
2. **Confirm per call:** pass `confirm: true` in the tool call arguments (required when using the hosted endpoint `https://mcp.statuser.cloud`).

Tools also carry MCP `readOnlyHint` and `destructiveHint` annotations so supporting clients show native confirmation prompts.

## Tools

Your MCP client automatically receives full parameter schemas on connection. Overview by toolset (`✏️` modifies data, `⚠️` irreversible):

<details>
<summary><b>account</b> — 16 tools</summary>

| Tool                   | Description                                                            | Write |
| ---------------------- | ---------------------------------------------------------------------- | :---: |
| `account_get`          | Current account profile                                                |       |
| `account_update`       | Update name, timezone, or AI assistant visibility                      |  ✏️   |
| `current_plan_get`     | Active plan with limits and feature flags                              |       |
| `plan_list`            | Public pricing plan catalog                                            |       |
| `call_balance_get`     | Remaining voice call credits and expiration                            |       |
| `activity_log_list`    | Account audit log (who changed what and when)                          |       |
| `activity_log_export`  | Export activity log as CSV                                             |       |
| `holiday_mode_get`     | Current holiday mode state                                             |       |
| `holiday_mode_set`     | Enable holiday mode until a date or turn it off                        |  ✏️   |
| `two_factor_info`      | Active 2FA method and available options                                |       |
| `telegram_linked_list` | Linked Telegram accounts and group chats                               |       |
| `telegram_set_topic`   | Bind or unbind a Telegram forum topic for alerts                       |  ✏️   |
| `max_linked_list`      | Linked MAX messenger accounts and group chats                          |       |
| `max_get_link`         | Generate bind links for MAX private or group chats                     |       |
| `max_unlink`           | Unlink a MAX account                                                   |  ✏️   |
| `max_set_2fa_account`  | Change the MAX account receiving 2FA codes                             |  ✏️   |

</details>

<details>
<summary><b>projects</b> — 9 tools</summary>

| Tool                         | Description                                                             | Write |
| ---------------------------- | ----------------------------------------------------------------------- | :---: |
| `project_list`               | List account projects                                                   |       |
| `project_create`             | Create a project (subject to plan limits)                               |  ✏️   |
| `project_update`             | Rename a project                                                        |  ✏️   |
| `project_delete`             | Delete a project and move its resources to another project              | ✏️ ⚠️ |
| `project_reorder`            | Reorder projects in the dashboard                                       |  ✏️   |
| `project_channel_list`       | Account channels and their enabled state in the project                 |       |
| `project_channel_set`        | Enable or disable a notification channel in a project                   |  ✏️   |
| `project_voice_calls_get`    | Voice alert config in a project (enabled state, delay, servers)         |       |
| `project_voice_calls_update` | Update project voice call settings                                      |  ✏️   |

</details>

<details>
<summary><b>monitors</b> — 24 tools</summary>

| Tool                              | Description                                                                                    | Write |
| --------------------------------- | ---------------------------------------------------------------------------------------------- | :---: |
| `monitor_list`                    | List all servers in the account                                                                |       |
| `monitor_get`                     | Full details for a single server                                                               |       |
| `monitor_create`                  | Create a server (`ping`, `http`, `keyword`, `tcp`, `dns`, `heartbeat`, `llm`, or `scenario`)   |  ✏️   |
| `monitor_bulk_create`             | Bulk create up to 100 monitors with a shared protocol (`http`, `ping`, `tcp`, `dns`, `keyword`) |  ✏️   |
| `monitor_update`                  | Partially update server settings                                                               |  ✏️   |
| `monitor_bulk_update`             | Bulk update settings or move up to 100 monitors to another project                             |  ✏️   |
| `monitor_pause`                   | Pause or resume checks (`action: pause` or `unpause`)                                          |  ✏️   |
| `monitor_bulk_pause`              | Bulk pause or resume up to 100 monitors                                                        |  ✏️   |
| `monitor_delete`                  | Delete a server and all check history                                                          |  ⚠️   |
| `monitor_bulk_delete`             | Bulk delete up to 100 monitors and all check history                                           |  ⚠️   |
| `monitor_test_notify`             | Send a test alert across configured notification channels                                      |  ✏️   |
| `monitor_run_scenario`            | Trigger an immediate scenario run (affects history and incidents)                              |  ✏️   |
| `monitor_get_scenario_run_latest` | Status and result of the latest manual scenario run                                            |       |
| `scenario_test`                   | Run a Playwright script in the sandbox without saving a server                                 |  ✏️   |
| `monitor_get_checks`              | Aggregated check history for uptime and latency charts                                         |       |
| `monitor_get_heartbeat_events`    | Heartbeat event log for `protocol: heartbeat` servers                                          |       |
| `monitor_heartbeat_ping`          | Send a manual heartbeat signal                                                                 |  ✏️   |
| `monitor_get_dns_history`         | DNS record change log for `protocol: dns` servers                                              |       |
| `maintenance_window_list`         | List maintenance windows for the account or a project                                          |       |
| `maintenance_window_get`          | Full details of a maintenance window (recurrence, servers, occurrences)                        |       |
| `maintenance_window_create`       | Create a one-off or recurring maintenance window to suppress alerts                            |  ✏️   |
| `maintenance_window_update`       | Update a maintenance window (title, schedule, recurrence, server list)                         |  ✏️   |
| `maintenance_window_end`          | End an active maintenance window early without removing future recurrences                     |  ✏️   |
| `maintenance_window_delete`       | Delete a maintenance window and all future recurrences                                         |  ⚠️   |

</details>

<details>
<summary><b>incidents</b> — 10 tools</summary>

| Tool                            | Description                                                                                           | Write |
| ------------------------------- | ----------------------------------------------------------------------------------------------------- | :---: |
| `incident_list`                 | List incidents across the account or for a specific server                                            |       |
| `incident_get`                  | Full incident card with diagnostics (screenshot, replay, `ping`/`nmap`/`mtr`/`traceroute`, timings)   |       |
| `incident_get_events`           | Chronological event timeline (status changes, alerts, comments, diagnostics)                          |       |
| `incident_get_server`           | Fetch the server associated with an incident                                                          |       |
| `incident_get_scenario_details` | Scenario failure diagnostics (failed test, Playwright error, console logs, media presence)            |       |
| `incident_generate_ai_summary`  | Generate or return cached Statuser AI incident summary                                                |  ✏️   |
| `incident_rate_ai_summary`      | Rate an AI summary (`positive` or `negative`)                                                         |  ✏️   |
| `incident_get_report_pdf`       | Download incident PDF report (Base64)                                                                 |       |
| `incident_delete`               | Permanently delete a closed incident (recalculates uptime upward)                                     |  ✏️   |
| `incident_bulk_delete`          | Bulk delete up to 100 closed incidents                                                                |  ⚠️   |

</details>

<details>
<summary><b>incident-comments</b> — 5 tools</summary>

| Tool                           | Description                                                                        | Write |
| ------------------------------ | ---------------------------------------------------------------------------------- | :---: |
| `incident_comment_list`        | List all comments on an incident                                                   |       |
| `incident_comment_create`      | Add a comment with text and attachments (`attached_local_files` in stdio mode)     |  ✏️   |
| `incident_comment_update`      | Edit comment text or attachments                                                   |  ✏️   |
| `incident_comment_delete`      | Delete a comment and its files                                                     |  ⚠️   |
| `incident_comment_upload_file` | Upload a local file as an attachment (`stdio` mode only)                           |  ✏️   |

</details>

<details>
<summary><b>status-pages</b> — 12 tools</summary>

| Tool                            | Description                                                          | Write |
| ------------------------------- | -------------------------------------------------------------------- | :---: |
| `status_page_list`              | List all status pages in the account                                 |       |
| `status_page_get`               | Full configuration of a single status page                           |       |
| `status_page_check_slug`        | Check if a status page slug is available                             |       |
| `status_page_check_domain`      | Verify custom domain availability and CNAME configuration            |       |
| `status_page_create`            | Create a status page                                                 |  ✏️   |
| `status_page_update`            | Partially update status page settings                                |  ✏️   |
| `status_page_set_groups`        | Replace server groups and server assignments on the status page      |  ✏️   |
| `status_page_publish`           | Publish (`published`) or unpublish (`unpublished`) a status page     |  ✏️   |
| `status_page_delete`            | Delete a status page                                                 |  ⚠️   |
| `status_page_subscriber_list`   | List status page subscribers (email, status, timestamps) and limits  |       |
| `status_page_subscriber_export` | Export subscribers as CSV                                            |       |
| `status_page_subscriber_delete` | Remove a subscriber                                                  |  ⚠️   |

</details>

<details>
<summary><b>status-page-reports</b> — 14 tools</summary>

Incident reports:

| Tool                                         | Description                                                        | Write |
| -------------------------------------------- | ------------------------------------------------------------------ | :---: |
| `status_page_incident_report_list`           | List published incident reports on a status page                   |       |
| `status_page_incident_report_publish`        | Publish an incident report with initial message and server impact  |  ✏️   |
| `status_page_incident_report_update`         | Update report metadata (title, start time)                         |  ✏️   |
| `status_page_incident_report_update_add`     | Append a timeline update with updated server statuses              |  ✏️   |
| `status_page_incident_report_update_edit`    | Edit a timeline message                                            |  ✏️   |
| `status_page_incident_report_update_delete`  | Delete a timeline update (the initial update cannot be removed)    |  ⚠️   |
| `status_page_incident_report_delete`         | Delete an entire incident report                                   |  ⚠️   |

Planned maintenance:

| Tool                                      | Description                                                               | Write |
| ----------------------------------------- | ------------------------------------------------------------------------- | :---: |
| `status_page_maintenance_list`            | List planned maintenance records on a status page                         |       |
| `status_page_maintenance_schedule`        | Schedule maintenance (window, services, `silence_alerts`, window ID)      |  ✏️   |
| `status_page_maintenance_update`          | Update planned maintenance metadata (including `silence_alerts`)          |  ✏️   |
| `status_page_maintenance_update_add`      | Append a timeline update                                                  |  ✏️   |
| `status_page_maintenance_update_edit`     | Edit a timeline message                                                   |  ✏️   |
| `status_page_maintenance_update_delete`   | Delete a timeline update (the initial update cannot be removed)           |  ⚠️   |
| `status_page_maintenance_delete`          | Delete a planned maintenance record                                       |  ⚠️   |

</details>

<details>
<summary><b>notifications</b> — 16 tools</summary>

Webhooks:

| Tool             | Description                                                                           | Write |
| ---------------- | ------------------------------------------------------------------------------------- | :---: |
| `webhook_list`   | List account webhooks                                                                 |       |
| `webhook_create` | Create a webhook with event subscriptions (`service_alerts`, `ssl_alerts`, etc.)      |  ✏️   |
| `webhook_update` | Partially update a webhook                                                            |  ✏️   |
| `webhook_delete` | Delete a webhook                                                                      |  ⚠️   |
| `webhook_test`   | Send a test webhook payload                                                           |  ✏️   |

Notification rules (`email`, `telegram`, `max` per subscription type):

| Tool                     | Description                                                            | Write |
| ------------------------ | ---------------------------------------------------------------------- | :---: |
| `notification_rule_list` | Current rule matrix (`project_id` selects monitoring project)          |       |
| `notification_rule_set`  | Enable or disable channels for a subscription type                     |  ✏️   |

Email channels:

| Tool                         | Description                                          | Write |
| ---------------------------- | ---------------------------------------------------- | :---: |
| `notification_email_list`    | Account email addresses and verification status      |       |
| `notification_email_add`     | Add an email address and send verification code      |  ✏️   |
| `notification_email_confirm` | Verify an email address with the code                |  ✏️   |
| `notification_email_resend`  | Resend verification code                             |  ✏️   |
| `notification_email_remove`  | Remove an email address                              |  ⚠️   |

Voice alert phones (verify numbers in the dashboard, enable per project via `project_channel_set`):

| Tool                             | Description                                        | Write |
| -------------------------------- | -------------------------------------------------- | :---: |
| `notification_phone_list`        | Account phone numbers and verification status      |       |
| `notification_phone_test`        | Trigger a test voice call (uses one call credit)   |  ✏️   |
| `notification_phone_test_result` | Result of the test call                            |       |
| `notification_phone_remove`      | Remove a phone number across all projects          |  ⚠️   |

</details>

## Example Prompts

- "Show all servers that are currently down."
- "Create a `nightly-export` heartbeat server with a 12-hour interval and 10-minute grace period."
- "Pause `staging-db` until the end of the day."
- "Check the latest incident on `api.example.com`, generate an AI summary, and export a PDF report with `ai_summary` and `diagnostics`."
- "Publish an incident report on status page `prod`: title `Investigating elevated API latency`, affected `api-1` and `api-2` as `degraded`."
- "Schedule a maintenance window `Nightly DB migration` for production servers from 03:00 to 04:00 MSK and mute alerts."
- "Enable holiday mode until Monday at 09:00."

## Troubleshooting

- **`STATUSER_API_KEY is not set`** — missing env variable in your MCP client config, or the client wasn't fully restarted (`Cmd+Q` on macOS for Claude Desktop).
- **`Statuser API 401`** — invalid or revoked API key; regenerate one at [statuser.cloud/my/account/api-keys](https://statuser.cloud/my/account/api-keys).
- **`Statuser API 403`** — feature requires a paid plan (webhooks, AI summaries, custom domains) or a plan limit has been reached; inspect `current_plan_get`.
- **`Statuser API 429 (too_many_requests)`** — rate limit exceeded; the server automatically retries once or twice according to `ratelimit-reset`.
- **`Refusing to call ...: this tool performs a write/destructive operation`** — [write protection](#write-protection) blocked the call; ask the assistant to pass `confirm: true`, or set `STATUSER_ALLOW_WRITE=1` locally.
- **`Missing or malformed API key`** — hosted client omitted `Authorization: Bearer your_api_key`.
- **`405` on hosted connection** — client is attempting legacy SSE instead of Streamable HTTP.
- **`STATUSER_TOOLSETS contains unknown toolsets`** — typo in toolset names; check valid names in [Toolsets](#toolsets).

## Compatibility

| Component       | Requirement                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------- |
| Hosted endpoint | Zero install; any MCP client supporting Streamable HTTP and custom headers                   |
| Node.js         | **22.19.0** or newer (local `npx` mode only)                                                 |
| MCP SDK         | `@modelcontextprotocol/sdk` >= **1.0**                                                       |
| Statuser API    | `v1` (`https://api.statuser.cloud`)                                                          |
| Clients         | Claude Code, Cursor, VS Code, Windsurf (hosted & local); Claude Desktop, Zed (local `stdio`) |

## See Also

- [Statuser CLI](https://github.com/statuser-cloud/cli) — manage servers, Playwright scenarios as code, maintenance windows, and cron heartbeats from the terminal and CI.
- [Statuser Examples](https://github.com/statuser-cloud/examples) — ready-to-use PostgreSQL/MySQL/MS SQL backup scripts, cron wrappers, systemd timers, and CI/CD configs.
- [Statuser Documentation](https://statuser.cloud/docs) and [API Reference](https://statuser.cloud/api-reference).
- [Glama MCP Server listing](https://glama.ai/mcp/servers/statuser-cloud/mcp) — inspect available tools and test online with [MCP Inspector](https://glama.ai/mcp/inspector).

<a href="https://glama.ai/mcp/servers/statuser-cloud/mcp">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/statuser-cloud/mcp/badge" alt="Statuser MCP server" />
</a>

## Feedback

Issues and feature requests: [issues](https://github.com/statuser-cloud/mcp/issues). For security vulnerabilities, please report privately — see [SECURITY.md](SECURITY.md).

General API questions: [Statuser API Reference](https://statuser.cloud/api-reference) or [info@statuser.cloud](mailto:info@statuser.cloud).

## License

MIT — see [LICENSE](LICENSE).
