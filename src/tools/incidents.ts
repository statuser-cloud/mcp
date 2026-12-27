import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerTool, type ToolContext } from '../tool.js';
import type {
  Expect,
  OkResponseBody,
  QueryParams,
  RequestBody,
  SameValues,
  SpecEnum,
} from '../generated/helpers.js';
import { MAX_BULK_IDS, runBulkById } from './bulk-helper.js';

type IncidentRateAiSummaryBody = RequestBody<
  '/v1/incidents/{incidentId}/ai-summary/rating',
  'post'
>;

type IncidentsByServerResponse = OkResponseBody<
  '/v1/servers/{serverId}/incidents',
  'get'
>;
type IncidentsListResponse = OkResponseBody<'/v1/incidents', 'get'>;
type IncidentResponse = OkResponseBody<'/v1/incidents/{incidentId}', 'get'>;
type IncidentEventsResponse = OkResponseBody<
  '/v1/incidents/{incidentId}/events',
  'get'
>;
type IncidentServerResponse = OkResponseBody<
  '/v1/incidents/{incidentId}/server',
  'get'
>;
type IncidentScenarioDetailsResponse = OkResponseBody<
  '/v1/incidents/{id}/scenario-details',
  'get'
>;
type IncidentAiSummaryResponse = OkResponseBody<
  '/v1/incidents/{incidentId}/ai-summary',
  'post'
>;
type IncidentRateAiSummaryResponse = OkResponseBody<
  '/v1/incidents/{incidentId}/ai-summary/rating',
  'post'
>;

const incidentStatusEnum = z.enum([
  'ongoing',
  'resolved',
  'dismissed',
  'auto_closed_changed',
  'auto_closed_timeout',
]);

const reportSection = z.enum([
  'ai_summary',
  'diagnostics',
  'technical_reference',
  'events',
]);

const ratingEnum = z.enum(['positive', 'negative']);

// Copied from the API; pinned so an added value fails the build instead of
// being rejected by the tool.
type _IncidentStatusesMatchApi = Expect<
  SameValues<
    z.infer<typeof incidentStatusEnum>,
    SpecEnum<QueryParams<'/v1/incidents', 'get'>['status']>
  >
>;
type _ReportSectionsMatchApi = Expect<
  SameValues<
    z.infer<typeof reportSection>,
    SpecEnum<
      QueryParams<'/v1/incidents/{incidentId}/report', 'get'>['sections']
    >
  >
>;
type _RatingsMatchApi = Expect<
  SameValues<
    z.infer<typeof ratingEnum>,
    SpecEnum<IncidentRateAiSummaryBody['rating']>
  >
>;

export function registerIncidentTools(
  server: McpServer,
  ctx: ToolContext,
): void {
  registerTool(server, ctx, {
    name: 'incident_list',
    title: 'List incidents',
    description:
      'Lists incidents (including `error_message` from the heartbeat `/fail` signal that opened the incident, if supplied; later `/fail` reasons while the incident is open are only in `monitor_get_heartbeat_events`). Without `server_id` — across the whole account, sorted by start time desc; with `server_id` — only that monitor. `status` and `project_id` filters apply only to the account-wide form. Time depth is limited by the `incident_retention_days` plan feature.',
    inputSchema: {
      server_id: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'Limit to one monitor. If set, `status` and `project_id` filters are ignored.',
        ),
      status: incidentStatusEnum.optional(),
      project_id: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'Only incidents of monitors in this project. Omitted, the whole account is returned.',
        ),
    },
    handler: async ({ server_id, status, project_id }, { client }) => {
      if (server_id !== undefined) {
        return client.call<IncidentsByServerResponse>({
          method: 'GET',
          path: `/v1/servers/${server_id}/incidents`,
        });
      }
      return client.call<IncidentsListResponse>({
        method: 'GET',
        path: '/v1/incidents',
        query: { status, project_id },
      });
    },
  });

  registerTool(server, ctx, {
    name: 'incident_get',
    title: 'Get incident',
    description:
      'Returns a detailed incident card: status, start/end time, root cause, `error_message` (optional failure reason from the heartbeat `/fail` signal that opened the incident; later `/fail` reasons are only in `monitor_get_heartbeat_events`), keyword, replay link, plus screenshot and per-location network diagnostics (headers, body, OpenSSL, ping/nmap/mtr/traceroute, timings). `screenshot` is only returned when `screenshots_enabled` is on the plan; `details` — only when `network_diagnostics_enabled`.',
    inputSchema: {
      id: z.number().int().positive(),
    },
    handler: async ({ id }, { client }) =>
      client.call<IncidentResponse>({
        method: 'GET',
        path: `/v1/incidents/${id}`,
      }),
  });

  registerTool(server, ctx, {
    name: 'incident_get_events',
    title: 'Get incident event timeline',
    description:
      'Returns the chronological event log of an incident: status changes, notifications sent (email/Telegram/MAX/webhooks), comments, page screenshots and network diagnostics. Useful for audits and timeline rendering. Every event has a `type` and a matching `meta`: `start`/`end` — no meta; `error`/`resolved` — check location and error code; `notification` — channel, recipient, delivery status; `comment` — text and attachments; `screenshot` — public URL of the page snapshot captured during the outage; `diagnostics` — the location diagnostics ran from and which blocks were collected (`headers`, `body`, `timing`, `resolved_ips`, `ping`, `traceroute`, `mtr`, `nmap`, `openssl`). `screenshot` and `diagnostics` events are only returned on plans with `screenshots_enabled` / `network_diagnostics_enabled`; `screenshot` also requires an HTTP monitor and only exists for incidents started after 2026-08-09.',
    inputSchema: {
      id: z.number().int().positive(),
    },
    handler: async ({ id }, { client }) =>
      client.call<IncidentEventsResponse>({
        method: 'GET',
        path: `/v1/incidents/${id}/events`,
      }),
  });

  registerTool(server, ctx, {
    name: 'incident_get_server',
    title: 'Get monitor by incident',
    description:
      'Shortcut: returns the monitor linked to a given incident in one call.',
    inputSchema: {
      id: z.number().int().positive(),
    },
    handler: async ({ id }, { client }) =>
      client.call<IncidentServerResponse>({
        method: 'GET',
        path: `/v1/incidents/${id}/server`,
      }),
  });

  registerTool(server, ctx, {
    name: 'incident_get_scenario_details',
    title: 'Get scenario incident diagnostics',
    description:
      'Diagnostics of an incident of a `scenario` monitor: the run that opened it — location, duration, the failed test, the Playwright error with its call log and the test console output — and whether a screenshot, video and trace were saved. The files themselves open on the incident page in the panel. Recorded once, by the run that opened the incident; 404 for incidents of other protocols.',
    inputSchema: {
      id: z.number().int().positive(),
    },
    handler: async ({ id }, { client }) =>
      client.call<IncidentScenarioDetailsResponse>({
        method: 'GET',
        path: `/v1/incidents/${id}/scenario-details`,
      }),
  });

  registerTool(server, ctx, {
    name: 'incident_generate_ai_summary',
    title: 'Generate AI summary for incident',
    description:
      'Generates (or returns the cached) AI summary of the incident — a short human-readable explanation of what happened and why, based on diagnostics. Idempotent: repeated calls return the same summary. Requires `network_diagnostics_enabled` on the plan.',
    write: true,
    inputSchema: {
      id: z.number().int().positive(),
    },
    handler: async ({ id }, { client }) =>
      client.call<IncidentAiSummaryResponse>({
        method: 'POST',
        path: `/v1/incidents/${id}/ai-summary`,
      }),
  });

  registerTool(server, ctx, {
    name: 'incident_rate_ai_summary',
    title: 'Rate AI summary',
    description:
      'Submits feedback on the AI summary: `positive` or `negative`. Pass `rating: null` to clear a previously set rating.',
    write: true,
    inputSchema: {
      id: z.number().int().positive(),
      rating: ratingEnum.nullable(),
    },
    handler: async ({ id, rating }, { client }) => {
      const body: IncidentRateAiSummaryBody = { rating };
      return client.call<IncidentRateAiSummaryResponse>({
        method: 'POST',
        path: `/v1/incidents/${id}/ai-summary/rating`,
        body,
      });
    },
  });

  registerTool(server, ctx, {
    name: 'incident_get_report_pdf',
    title: 'Download incident PDF report',
    description:
      'Downloads a ready-to-attach PDF report for the incident. Returns metadata plus the base64-encoded file. Section composition is controlled by `sections` (`ai_summary`, `diagnostics`, `technical_reference`, `events`). Requires `incident_report_enabled` on the plan — otherwise 403.',
    inputSchema: {
      id: z.number().int().positive(),
      sections: z
        .array(reportSection)
        .optional()
        .describe(
          'Which sections to include. Defaults to all on the server side.',
        ),
    },
    handler: async ({ id, sections }, { client }) => {
      const res = await client.callBinary({
        method: 'GET',
        path: `/v1/incidents/${id}/report`,
        query: { sections },
      });
      return {
        filename: res.filename ?? `incident-${id}.pdf`,
        content_type: res.contentType,
        size_bytes: res.bytes.byteLength,
        pdf_base64: res.bytes.toString('base64'),
      };
    },
  });

  registerTool(server, ctx, {
    name: 'incident_delete',
    title: 'Delete incident',
    description:
      'Permanently deletes an incident together with its network diagnostics, screenshot, comments, AI summary and notification history. Irreversible — always confirm with the user before calling. Uptime and SLA are computed from incidents, so deleting one raises the reported availability of the monitor on status pages and in every report generated afterwards (already issued reports keep their numbers). Only a closed incident can be deleted: an `ongoing` one returns 409 — wait for recovery first, otherwise the next failed check reopens it.',
    write: true,
    inputSchema: {
      id: z.number().int().positive(),
    },
    handler: async ({ id }, { client }) => {
      await client.call({ method: 'DELETE', path: `/v1/incidents/${id}` });
      return { deleted: true, id };
    },
  });

  registerTool(server, ctx, {
    name: 'incident_bulk_delete',
    title: 'Bulk delete incidents',
    description:
      'Permanently deletes up to 100 closed incidents sequentially together with their network diagnostics, screenshots, comments, AI summaries and notification history. Irreversible — always confirm the exact IDs with the user first. Uptime and SLA are recalculated upward afterwards (already issued reports keep their numbers). Only closed incidents can be deleted: an `ongoing` incident returns 409 and is recorded as a per-ID error while remaining closed incidents continue. Stops early on 401/429 and marks remaining IDs as `not_attempted`.',
    write: true,
    inputSchema: {
      ids: z
        .array(z.number().int().positive())
        .min(1)
        .max(MAX_BULK_IDS)
        .describe(
          'Incident IDs to delete (1–100). Duplicates are deduplicated.',
        ),
    },
    handler: async ({ ids }, { client, signal }) =>
      runBulkById(
        ids,
        async (id) => {
          await client.call({
            method: 'DELETE',
            path: `/v1/incidents/${id}`,
            signal,
          });
        },
        { signal },
      ),
  });
}
