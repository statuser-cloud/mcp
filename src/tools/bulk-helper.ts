import {
  BulkAllFailedError,
  StatuserApiError,
  formatUnknownError,
} from '../errors.js';

export const MAX_BULK_IDS = 100;

export interface BulkItemOutcome {
  id: number;
  status: 'ok' | 'error' | 'not_attempted';
  http_status?: number;
  error_code?: string;
  outcome_unknown?: boolean;
  message?: string;
}

export interface BulkOperationResult {
  total: number;
  succeeded_count: number;
  failed_count: number;
  not_attempted_count: number;
  aborted?: 'unauthorized' | 'rate_limited' | 'cancelled' | 'error';
  results: BulkItemOutcome[];
}

function toApiErrorOutcome(id: number, err: StatuserApiError): BulkItemOutcome {
  return {
    id,
    status: 'error',
    http_status: err.status,
    ...(err.errorCode ? { error_code: err.errorCode } : undefined),
    message: err.message,
  };
}

/**
 * Runs a single-ID operation sequentially across a deduplicated list of IDs.
 * Stops early on cancellation, 401/429, or unexpected mid-batch failures,
 * marking unattempted IDs as `not_attempted`. Throws `BulkAllFailedError`
 * when zero items succeed and at least one API call failed.
 */
export async function runBulkById<
  Extra extends Record<string, unknown> = Record<string, never>,
>(
  ids: readonly number[],
  execute: (id: number) => Promise<void>,
  options: { signal?: AbortSignal; extraFields?: Extra } = {},
): Promise<BulkOperationResult & Extra> {
  const { signal, extraFields } = options;
  const uniqueIds = [...new Set(ids)];
  const results: BulkItemOutcome[] = [];
  let succeededCount = 0;
  let failedCount = 0;
  let notAttemptedCount = 0;
  let aborted: BulkOperationResult['aborted'];

  const markRemainingNotAttempted = (fromIndex: number) => {
    for (let j = fromIndex; j < uniqueIds.length; j += 1) {
      results.push({ id: uniqueIds[j]!, status: 'not_attempted' });
      notAttemptedCount += 1;
    }
  };

  for (let i = 0; i < uniqueIds.length; i += 1) {
    if (signal?.aborted) {
      aborted = 'cancelled';
      markRemainingNotAttempted(i);
      break;
    }

    const id = uniqueIds[i]!;
    try {
      await execute(id);
      results.push({ id, status: 'ok' });
      succeededCount += 1;
    } catch (err) {
      if (signal?.aborted) {
        if (succeededCount === 0) throw err;
        results.push({
          id,
          status: 'error',
          outcome_unknown: true,
          message: 'Operation cancelled',
        });
        failedCount += 1;
        aborted = 'cancelled';
        markRemainingNotAttempted(i + 1);
        break;
      }

      if (err instanceof StatuserApiError) {
        results.push(toApiErrorOutcome(id, err));
        failedCount += 1;
        if (err.status === 401 || err.status === 429) {
          aborted = err.status === 401 ? 'unauthorized' : 'rate_limited';
          markRemainingNotAttempted(i + 1);
          break;
        }
        continue;
      }

      // Unexpected failure (network drop/timeout, bug): if nothing has succeeded
      // yet, rethrow so tool wrappers classify and report it as an internal error;
      // after partial progress, halt immediately and preserve what succeeded.
      if (succeededCount === 0) throw err;

      results.push({
        id,
        status: 'error',
        outcome_unknown: true,
        message: formatUnknownError(err),
      });
      failedCount += 1;
      aborted = 'error';
      markRemainingNotAttempted(i + 1);
      break;
    }
  }

  const payload = {
    ...(extraFields as Extra),
    total: uniqueIds.length,
    succeeded_count: succeededCount,
    failed_count: failedCount,
    not_attempted_count: notAttemptedCount,
    ...(aborted ? { aborted } : undefined),
    results,
  };

  if (succeededCount === 0 && failedCount > 0) {
    const has5xx = results.some(
      (r) => r.http_status !== undefined && r.http_status >= 500,
    );
    throw new BulkAllFailedError(has5xx ? 'api_5xx' : 'api_4xx', payload);
  }

  return payload;
}
