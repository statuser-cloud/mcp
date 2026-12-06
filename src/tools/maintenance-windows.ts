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

type MaintenanceWindowListQuery = QueryParams<'/v1/maintenance-windows', 'get'>;
type MaintenanceWindowCreateBody = RequestBody<
  '/v1/maintenance-windows',
  'post'
>;
type MaintenanceWindowUpdateBody = RequestBody<
  '/v1/maintenance-windows/{id}',
  'patch'
>;

type MaintenanceWindowListResponse = OkResponseBody<
  '/v1/maintenance-windows',
  'get'
>;
type MaintenanceWindowGetResponse = OkResponseBody<
  '/v1/maintenance-windows/{id}',
  'get'
>;
type MaintenanceWindowCreateResponse = OkResponseBody<
  '/v1/maintenance-windows',
  'post'
>;
type MaintenanceWindowUpdateResponse = OkResponseBody<
  '/v1/maintenance-windows/{id}',
  'patch'
>;
type MaintenanceWindowEndResponse = OkResponseBody<
  '/v1/maintenance-windows/{id}/end-now',
  'post'
>;

const stateEnum = z.enum(['active', 'upcoming', 'past']);
const recurrenceFreqEnum = z.enum(['daily', 'weekly', 'monthly']);

const RECURRENCE_MAX_INTERVAL: Record<
  z.infer<typeof recurrenceFreqEnum>,
  number
> = {
  daily: 365,
  weekly: 52,
  monthly: 12,
};

const isoDateTime = (description: string) =>
  z.string().datetime({ offset: true }).describe(description);

// Copied from the API; pinned so a new state or recurrence frequency fails
// the build instead of going unnoticed.
type _StatesMatchApi = Expect<
  SameValues<
    z.infer<typeof stateEnum>,
    SpecEnum<MaintenanceWindowListQuery['state']>
  >
>;
type _RecurrenceFreqsMatchApi = Expect<
  SameValues<
    z.infer<typeof recurrenceFreqEnum>,
    SpecEnum<NonNullable<MaintenanceWindowCreateBody['recurrence']>['freq']>
  >
>;

const recurrenceSchema = z
  .object({
    freq: recurrenceFreqEnum.describe(
      'Repeat cadence: `daily`, `weekly`, or `monthly`. Time of day and duration are derived from `starts_at`/`ends_at` in `timezone`.',
    ),
    interval: z
      .number()
      .int()
      .min(1)
      .max(365)
      .describe(
        'Repeat interval (e.g. `1` = every day/week/month; max 365 for `daily`, 52 for `weekly`, 12 for `monthly`).',
      ),
    weekdays: z
      .array(z.number().int().min(1).max(7))
      .min(1)
      .max(7)
      .optional()
      .describe(
        'Only for `weekly`: weekdays 1..7 (1 = Monday, 7 = Sunday). The weekday of the initial window must be included.',
      ),
    until: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe(
        'Inclusive end date for repeats in `YYYY-MM-DD` (evaluated in window `timezone`).',
      ),
    count: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .optional()
      .describe('Total number of occurrences including the first one.'),
  })
  .superRefine((val, ctx) => {
    const maxInterval = RECURRENCE_MAX_INTERVAL[val.freq];
    if (val.interval > maxInterval) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['interval'],
        message: `Interval for "${val.freq}" recurrence must be <= ${maxInterval}`,
      });
    }
  });

export function registerMaintenanceWindowTools(
  server: McpServer,
  ctx: ToolContext,
): void {
  registerTool(server, ctx, {
    name: 'maintenance_window_list',
    title: 'List maintenance windows',
    description:
      'Lists alert-suppressing maintenance windows across the account or for a specific `project_id`, optionally filtered by `state` (`active`, `upcoming`, `past`). During a maintenance window, checks still run and incidents are still recorded, while outage notifications are held until the window ends.',
    inputSchema: {
      project_id: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Return windows for this project only.'),
      state: stateEnum
        .optional()
        .describe('Filter by state: `active`, `upcoming`, or `past`.'),
    },
    handler: async ({ project_id, state }, { client }) => {
      const query: MaintenanceWindowListQuery = {
        ...(project_id !== undefined ? { project_id } : undefined),
        ...(state !== undefined ? { state } : undefined),
      };
      return client.call<MaintenanceWindowListResponse>({
        method: 'GET',
        path: '/v1/maintenance-windows',
        query,
      });
    },
  });

  registerTool(server, ctx, {
    name: 'maintenance_window_get',
    title: 'Get a maintenance window',
    description:
      'Returns full details of one maintenance window: time bounds, recurrence rule, `server_ids`, current occurrence, upcoming occurrences, and linked status page maintenance (if any).',
    inputSchema: {
      window_id: z.number().int().positive(),
    },
    handler: async ({ window_id }, { client }) =>
      client.call<MaintenanceWindowGetResponse>({
        method: 'GET',
        path: `/v1/maintenance-windows/${window_id}`,
      }),
  });

  registerTool(server, ctx, {
    name: 'maintenance_window_create',
    title: 'Create a maintenance window',
    description:
      'Creates a one-off or recurring maintenance window for servers in a project (`server_ids`, all from the same project). Monitoring continues normally, while outage notifications are suppressed during each occurrence; if a server is still down when the window ends, the alert is sent immediately after. Max duration is 90 days. Omit `project_id` to use the oldest project.',
    write: true,
    inputSchema: {
      project_id: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Project id. Defaults to the oldest project in the account.'),
      title: z.string().min(1).max(255),
      starts_at: isoDateTime(
        'ISO 8601 start time of the window or first occurrence (with `Z` or numeric offset).',
      ),
      ends_at: isoDateTime(
        'ISO 8601 end time of the window or first occurrence (with `Z` or numeric offset); max 90 days after `starts_at`.',
      ),
      timezone: z
        .string()
        .optional()
        .describe(
          'IANA timezone for recurrence calculations (e.g. `Europe/Moscow`). Defaults to the account timezone.',
        ),
      recurrence: recurrenceSchema
        .nullable()
        .optional()
        .describe('Recurrence rule, or `null`/omitted for a one-off window.'),
      server_ids: z
        .array(z.number().int().positive())
        .min(1)
        .max(1000)
        .describe('Monitor ids in the project covered by this window.'),
    },
    handler: async (args, { client }) => {
      const body: MaintenanceWindowCreateBody = args;
      return client.call<MaintenanceWindowCreateResponse>({
        method: 'POST',
        path: '/v1/maintenance-windows',
        body,
      });
    },
  });

  registerTool(server, ctx, {
    name: 'maintenance_window_update',
    title: 'Update a maintenance window',
    description:
      'Partial update of a maintenance window; omitted fields stay unchanged. New schedule takes effect from the next occurrence without interrupting a running occurrence (for a running one-off window `ends_at` can extend or shorten it, not before now). Changes to `server_ids` apply immediately. Pass `recurrence: null` to convert a recurring window into a one-off window. Windows linked to status page planned maintenance (`status_page_maintenance_id !== null`) cannot be edited directly (409) — edit them via `status_page_maintenance_update`.',
    write: true,
    inputSchema: {
      window_id: z.number().int().positive(),
      title: z.string().min(1).max(255).optional(),
      starts_at: isoDateTime(
        'ISO 8601 start time (with `Z` or numeric offset).',
      ).optional(),
      ends_at: isoDateTime(
        'ISO 8601 end time (with `Z` or numeric offset).',
      ).optional(),
      timezone: z.string().optional(),
      recurrence: recurrenceSchema.nullable().optional(),
      server_ids: z
        .array(z.number().int().positive())
        .min(1)
        .max(1000)
        .optional(),
    },
    handler: async ({ window_id, ...patch }, { client }) => {
      const body: MaintenanceWindowUpdateBody = patch;
      return client.call<MaintenanceWindowUpdateResponse>({
        method: 'PATCH',
        path: `/v1/maintenance-windows/${window_id}`,
        body,
      });
    },
  });

  registerTool(server, ctx, {
    name: 'maintenance_window_end',
    title: 'End active maintenance window now',
    description:
      'Ends the currently active occurrence of a maintenance window immediately while keeping any scheduled future recurrences. Servers in the window that are currently down will emit alerts right away. Windows linked to status page planned maintenance (`status_page_maintenance_id !== null`) cannot be ended here (409) — update the end time via `status_page_maintenance_update`.',
    write: true,
    inputSchema: {
      window_id: z.number().int().positive(),
    },
    handler: async ({ window_id }, { client }) =>
      client.call<MaintenanceWindowEndResponse>({
        method: 'POST',
        path: `/v1/maintenance-windows/${window_id}/end-now`,
      }),
  });

  registerTool(server, ctx, {
    name: 'maintenance_window_delete',
    title: 'Delete a maintenance window',
    description:
      'Deletes a maintenance window and all its recurrences. Irreversible. Any server in the window that is currently down will emit an alert right away. Windows linked to status page planned maintenance (`status_page_maintenance_id !== null`) cannot be deleted directly (409) — delete the planned maintenance via `status_page_maintenance_delete`.',
    write: true,
    inputSchema: {
      window_id: z.number().int().positive(),
    },
    handler: async ({ window_id }, { client }) => {
      await client.call({
        method: 'DELETE',
        path: `/v1/maintenance-windows/${window_id}`,
      });
      return { deleted: true, window_id };
    },
  });
}
