import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BulkAllFailedError, InvalidArgsError } from '../errors.js';
import { registerTool, type ToolContext } from '../tool.js';
import type {
  Expect,
  OkResponseBody,
  RequestBody,
  SameValues,
  SpecEnum,
} from '../generated/helpers.js';
import { MAX_BULK_IDS, runBulkById } from './bulk-helper.js';
import {
  dnsRecordTypeEnum,
  headerSchema,
  httpAuthTypeEnum,
  httpMethodEnum,
  keywordModeEnum,
  locationEnum,
} from './monitors.js';

type BulkCreateMonitorBody = RequestBody<'/v1/servers/bulk', 'post'>;
type BulkCreateMonitorResponse = OkResponseBody<'/v1/servers/bulk', 'post'>;
type UpdateMonitorBody = RequestBody<'/v1/servers/{id}', 'patch'>;

const bulkProtocolEnum = z.enum(['http', 'ping', 'tcp', 'dns', 'keyword']);

type _BulkProtocolsMatchApi = Expect<
  SameValues<
    z.infer<typeof bulkProtocolEnum>,
    SpecEnum<BulkCreateMonitorBody['protocol']>
  >
>;
type _BulkHttpMethodsMatchApi = Expect<
  SameValues<
    z.infer<typeof httpMethodEnum>,
    SpecEnum<BulkCreateMonitorBody['http_method']>
  >
>;
type _BulkKeywordModesMatchApi = Expect<
  SameValues<
    z.infer<typeof keywordModeEnum>,
    SpecEnum<BulkCreateMonitorBody['keyword_mode']>
  >
>;
type _BulkHttpAuthTypesMatchApi = Expect<
  SameValues<
    z.infer<typeof httpAuthTypeEnum>,
    SpecEnum<BulkCreateMonitorBody['http_auth_type']>
  >
>;
type _BulkLocationsMatchApi = Expect<
  SameValues<
    z.infer<typeof locationEnum>,
    SpecEnum<BulkCreateMonitorBody['locations']>
  >
>;
type _UpdateLocationsMatchApi = Expect<
  SameValues<
    z.infer<typeof locationEnum>,
    SpecEnum<UpdateMonitorBody['locations']>
  >
>;
type _BulkDnsRecordTypesMatchApi = Expect<
  SameValues<
    z.infer<typeof dnsRecordTypeEnum>,
    SpecEnum<BulkCreateMonitorBody['dns_record_types']>
  >
>;

const bulkCreateItemSchema = z.object({
  host: z
    .string()
    .min(1)
    .max(300)
    .describe(
      'Host or URL to monitor: URL for `http`/`keyword`, hostname or IP for `ping`/`tcp`/`dns`.',
    ),
  name: z
    .string()
    .max(150)
    .nullable()
    .optional()
    .describe('Optional display name for this monitor.'),
  port: z
    .number()
    .int()
    .min(1)
    .max(65535)
    .optional()
    .describe(
      'Optional per-item TCP port (for `protocol = "tcp"`). Overrides the shared `port` for this item.',
    ),
});

export function registerMonitorBulkTools(
  server: McpServer,
  ctx: ToolContext,
): void {
  registerTool(server, ctx, {
    name: 'monitor_bulk_create',
    title: 'Bulk create monitors',
    description:
      'Creates up to 100 monitors with a shared `protocol` (`http`, `ping`, `tcp`, `dns`, `keyword`) and shared check settings in one request. Duplicates and items over the remaining plan quota are skipped row-by-row without rolling back created monitors; returns per-row statuses (`created`, `skipped_duplicate`, `skipped_quota`, `error`). Defaults mirror the panel (timeout 30 s, interval 300 s, `http_method: "head"` for `http` and `"get"` for `keyword`, `is_follow_redirects: true` for `http`/`keyword`, SSL and domain checks off unless requested). Protocol requirements: `keyword` requires `keyword` and `keyword_mode`; `dns` requires `dns_record_types`; `tcp` requires `port` either shared at top level or per item.',
    write: true,
    inputSchema: {
      project_id: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'Target project ID. Omitted, monitors go to the oldest project of the account. See `project_list`.',
        ),
      protocol: bulkProtocolEnum.describe(
        'Shared monitor protocol applied to every item in the batch (`http`, `ping`, `tcp`, `dns`, `keyword`).',
      ),
      items: z
        .array(bulkCreateItemSchema)
        .min(1)
        .max(MAX_BULK_IDS)
        .describe('Monitors to create (1–100 items per call).'),
      port: z
        .number()
        .int()
        .min(1)
        .max(65535)
        .optional()
        .describe(
          'Shared TCP port for `protocol = "tcp"` (used when an item does not specify its own `port`).',
        ),
      http_method: httpMethodEnum
        .optional()
        .describe('HTTP method for `http`/`keyword`. Defaults to `head`.'),
      body: z
        .string()
        .nullable()
        .optional()
        .describe('Request body for `http`/`keyword`.'),
      keyword: z
        .string()
        .max(256)
        .nullable()
        .optional()
        .describe('Substring to check on the page. Required for `keyword`.'),
      keyword_mode: keywordModeEnum
        .nullable()
        .optional()
        .describe(
          'Whether the keyword must be `present` or `absent`. Required for `keyword`.',
        ),
      headers: z
        .array(headerSchema)
        .max(50)
        .optional()
        .describe('Custom request headers (up to 50) for `http`/`keyword`.'),
      http_auth_type: httpAuthTypeEnum
        .optional()
        .describe(
          'HTTP authentication (`none`, `basic`, `bearer`) for `http`/`keyword`.',
        ),
      http_auth_username: z
        .string()
        .max(256)
        .optional()
        .describe('Login for `http_auth_type = "basic"`.'),
      http_auth_password: z
        .string()
        .max(4096)
        .optional()
        .describe(
          'Password for `http_auth_type = "basic"` (stored encrypted).',
        ),
      http_auth_token: z
        .string()
        .max(4096)
        .optional()
        .describe(
          'Bearer token for `http_auth_type = "bearer"` (stored encrypted).',
        ),
      is_follow_redirects: z
        .boolean()
        .optional()
        .describe(
          'Follow HTTP redirects. Defaults to true for `http`/`keyword`.',
        ),
      success_http_codes: z
        .array(z.string())
        .optional()
        .describe(
          'Successful HTTP status codes or masks (e.g. `200`, `2xx`) for `http`/`keyword`.',
        ),
      request_timeout: z
        .number()
        .int()
        .min(1)
        .max(60)
        .optional()
        .describe('Check timeout in seconds (1–60). Defaults to 30.'),
      check_interval: z
        .number()
        .int()
        .min(60)
        .max(3600)
        .optional()
        .describe(
          'Interval between checks in seconds (60–3600). Defaults to 300.',
        ),
      incident_confirm_delay: z
        .number()
        .int()
        .min(0)
        .max(3600)
        .optional()
        .describe(
          'Failure confirmation delay in seconds (0–3600). Team plan feature.',
        ),
      is_ssl_check: z
        .boolean()
        .optional()
        .describe('Enable SSL certificate checks. Defaults to false.'),
      is_domain_check: z
        .boolean()
        .optional()
        .describe('Enable domain expiration checks. Defaults to false.'),
      is_blocklist_check: z
        .boolean()
        .optional()
        .describe('Enable RKN blocklist monitoring (`http`/`keyword`/`dns`).'),
      is_latency_alert_enabled: z
        .boolean()
        .optional()
        .describe('Enable slow-response alerts (`http`/`keyword`/`tcp`).'),
      latency_trigger_ms: z
        .number()
        .int()
        .min(50)
        .max(60000)
        .optional()
        .describe('Latency alert threshold in ms (50–60000).'),
      locations: z
        .array(locationEnum)
        .optional()
        .describe('Locations to run checks from (see `current_plan_get`).'),
      dns_record_types: z
        .array(dnsRecordTypeEnum)
        .optional()
        .describe('DNS record types to watch. Required for `dns`.'),
    },
    handler: async (args, { client, signal }) => {
      if (args.protocol === 'keyword') {
        if (!args.keyword?.trim()) {
          throw new InvalidArgsError(
            '`keyword` is required when `protocol` is "keyword".',
          );
        }
        if (args.keyword_mode == null) {
          throw new InvalidArgsError(
            '`keyword_mode` ("present" or "absent") is required when `protocol` is "keyword".',
          );
        }
      }
      if (
        args.protocol === 'dns' &&
        (!args.dns_record_types || args.dns_record_types.length === 0)
      ) {
        throw new InvalidArgsError(
          '`dns_record_types` is required when `protocol` is "dns".',
        );
      }
      if (
        args.protocol === 'tcp' &&
        args.port === undefined &&
        args.items.some((item) => item.port === undefined)
      ) {
        throw new InvalidArgsError(
          'TCP monitors require a shared `port` or a `port` on every item.',
        );
      }

      const isHttpLike =
        args.protocol === 'http' || args.protocol === 'keyword';
      const defaultHttpMethod =
        args.protocol === 'keyword'
          ? 'get'
          : args.protocol === 'http'
            ? 'head'
            : undefined;
      const body: BulkCreateMonitorBody = {
        ...args,
        http_method: args.http_method ?? defaultHttpMethod,
        is_follow_redirects: args.is_follow_redirects ?? isHttpLike,
        request_timeout: args.request_timeout ?? 30,
        check_interval: args.check_interval ?? 300,
        is_ssl_check: args.is_ssl_check ?? false,
        is_domain_check: args.is_domain_check ?? false,
      };
      const res = await client.call<BulkCreateMonitorResponse>({
        method: 'POST',
        path: '/v1/servers/bulk',
        body,
        signal,
      });
      if (
        res.created_count === 0 &&
        (res.error_count > 0 || res.skipped_quota_count > 0)
      ) {
        throw new BulkAllFailedError('api_4xx', res);
      }
      return res;
    },
  });

  registerTool(server, ctx, {
    name: 'monitor_bulk_pause',
    title: 'Bulk pause or resume monitors',
    description:
      'Pauses (`action = "pause"`) or resumes (`action = "unpause"`) up to 100 monitors sequentially, returning per-ID results. On resume, plan-feature gating is re-evaluated per monitor. Stops early on cancellation, 401/429, or unexpected mid-batch errors and marks remaining IDs as `not_attempted`.',
    write: true,
    inputSchema: {
      ids: z
        .array(z.number().int().positive())
        .min(1)
        .max(MAX_BULK_IDS)
        .describe('Monitor IDs (1–100). Duplicates are deduplicated.'),
      action: z.enum(['pause', 'unpause']),
    },
    handler: async ({ ids, action }, { client, signal }) =>
      runBulkById(
        ids,
        async (id) => {
          await client.call({
            method: 'PATCH',
            path: `/v1/servers/${id}/${action}`,
            signal,
          });
        },
        { signal, extraFields: { action } },
      ),
  });

  registerTool(server, ctx, {
    name: 'monitor_bulk_update',
    title: 'Bulk update or move monitors',
    description:
      'Applies shared setting updates sequentially to up to 100 monitors, returning per-ID results. Pass `project_id` to move monitors to another project — moved monitors adopt the target project notification rules and channels and disappear from the old project status pages. At least one update field must be provided. Plan-feature constraints apply per monitor.',
    write: true,
    inputSchema: {
      ids: z
        .array(z.number().int().positive())
        .min(1)
        .max(MAX_BULK_IDS)
        .describe(
          'Monitor IDs to update (1–100). Duplicates are deduplicated.',
        ),
      project_id: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'Target project ID to move monitors into. See `project_list`.',
        ),
      check_interval: z
        .number()
        .int()
        .min(60)
        .max(31_536_000)
        .optional()
        .describe(
          'New check interval in seconds (60–3600 for standard protocols, up to 31536000 for heartbeat; plan floor applies).',
        ),
      request_timeout: z
        .union([z.number().int().min(1).max(60), z.literal(120)])
        .optional()
        .describe(
          'New timeout in seconds (1–60, or 15/30/45/60/120 for scenario).',
        ),
      locations: z
        .array(locationEnum)
        .optional()
        .describe('New check locations (see `current_plan_get`).'),
      incident_confirm_delay: z
        .number()
        .int()
        .min(0)
        .max(3600)
        .optional()
        .describe('Incident confirmation delay in seconds (0–3600).'),
      is_follow_redirects: z
        .boolean()
        .optional()
        .describe('Follow HTTP redirects (`http`/`keyword`).'),
      success_http_codes: z
        .array(z.string())
        .optional()
        .describe('Successful HTTP status codes or masks (`http`/`keyword`).'),
      is_ssl_check: z
        .boolean()
        .optional()
        .describe('Enable or disable SSL certificate checks.'),
      is_domain_check: z
        .boolean()
        .optional()
        .describe('Enable or disable domain expiration checks.'),
      is_blocklist_check: z
        .boolean()
        .optional()
        .describe('Enable or disable RKN blocklist monitoring.'),
      is_latency_alert_enabled: z
        .boolean()
        .optional()
        .describe('Enable or disable slow-response alerts.'),
      latency_trigger_ms: z
        .number()
        .int()
        .min(50)
        .max(60000)
        .optional()
        .describe('Slow-response threshold in ms (50–60000).'),
    },
    handler: async ({ ids, ...patch }, { client, signal }) => {
      if (Object.values(patch).every((v) => v === undefined)) {
        throw new InvalidArgsError(
          'Specify at least one field to update (e.g. project_id, check_interval, locations, is_ssl_check).',
        );
      }
      const body: UpdateMonitorBody = patch;
      return runBulkById(
        ids,
        async (id) => {
          await client.call({
            method: 'PATCH',
            path: `/v1/servers/${id}`,
            body,
            signal,
          });
        },
        { signal },
      );
    },
  });

  registerTool(server, ctx, {
    name: 'monitor_bulk_delete',
    title: 'Bulk delete monitors',
    description:
      'Permanently deletes up to 100 monitors sequentially together with their history, incidents and alert settings. Irreversible — always confirm the exact IDs with the user first. To stop checks temporarily without losing history, use `monitor_bulk_pause` instead.',
    write: true,
    inputSchema: {
      ids: z
        .array(z.number().int().positive())
        .min(1)
        .max(MAX_BULK_IDS)
        .describe(
          'Monitor IDs to delete (1–100). Duplicates are deduplicated.',
        ),
    },
    handler: async ({ ids }, { client, signal }) =>
      runBulkById(
        ids,
        async (id) => {
          await client.call({
            method: 'DELETE',
            path: `/v1/servers/${id}`,
            signal,
          });
        },
        { signal },
      ),
  });
}
