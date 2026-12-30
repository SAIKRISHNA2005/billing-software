import axios from 'axios';

export interface AppsScriptRequest<T = unknown> {
  action: string;
  payload?: T;
  sessionToken?: string | null;
}

export interface ApiResponse<T = unknown> {
  success: boolean;
  data: T | null;
  message: string;
  errors?: Array<{ field?: string; message: string; code?: string }>;
}

/**
 * Translates an Apps Script ApiResponse into an appropriate HTTP status code.
 */
export function getHttpStatusForApiResponse<T = unknown>(result: ApiResponse<T>): number {
  if (result.success) return 200;

  const code = result.errors?.[0]?.code || '';
  const msg = (result.message || '').toLowerCase();

  if (
    code === 'UNAUTHORIZED' ||
    code === 'APPS_SCRIPT_AUTH_ERROR' ||
    msg.includes('authentication required') ||
    msg.includes('session invalid') ||
    msg.includes('session expired') ||
    msg.startsWith('unauthorized')
  ) {
    return 401;
  }

  if (code === 'IDEMPOTENCY_KEY_REUSE') {
    return 422;
  }

  if (
    code === 'CONCURRENCY_CONFLICT' ||
    code === 'DEPENDENCY_CONFLICT' ||
    code === 'CORRUPT_VERSION_STATE' ||
    code === 'DUPLICATE_PRIMARY_KEY' ||
    code === 'FENCING_VIOLATION' ||
    code === 'IDEMPOTENCY_IN_PROGRESS' ||
    code === 'RECONCILIATION_REQUIRED' ||
    msg.includes('concurrency_conflict') ||
    msg.includes('dependency_conflict')
  ) {
    return 409;
  }

  if (
    code === 'FORBIDDEN' ||
    msg.startsWith('forbidden:') ||
    msg.includes('insufficient privileges')
  ) {
    return 403;
  }

  if (
    code === 'APPS_SCRIPT_TIMEOUT' ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('deadline exceeded')
  ) {
    return 504;
  }

  if (
    code === 'BACKEND_CONNECTION_ERROR' ||
    code === 'INVALID_JSON_RESPONSE' ||
    code === 'APPS_SCRIPT_404' ||
    msg.includes('failed to communicate with google apps script')
  ) {
    return 502;
  }

  if (
    code === 'INTERNAL_ERROR' ||
    code === 'LEDGER_UNAVAILABLE' ||
    code === 'LEDGER_CORRUPT' ||
    code === 'JOURNAL_UNAVAILABLE' ||
    code === 'JOURNAL_CORRUPT' ||
    code === 'SECURITY_MISCONFIGURATION' ||
    msg.includes('unexpected server error') ||
    msg.includes('configuration error') ||
    msg.includes('failed to connect to google sheet')
  ) {
    return 500;
  }

  if (
    code === 'NOT_FOUND' ||
    msg.includes('not found')
  ) {
    return 404;
  }

  return 400;
}

/**
 * Returns true only when retrying a failed transport call is safe
 * (read-only action or explicit idempotencyKey supplied).
 */
export function isRetryableAppsScriptCall(action: string, payload?: unknown): boolean {
  if (payload && typeof payload === 'object' && typeof (payload as Record<string, unknown>).idempotencyKey === 'string') {
    if (((payload as Record<string, unknown>).idempotencyKey as string).trim().length >= 8) {
      return true;
    }
  }
  const act = String(action || '').trim().toLowerCase();
  if (!act) return false;
  if (
    act === 'health' ||
    act === 'auth.me' ||
    act === 'documents.auth' ||
    act === 'documents.folder' ||
    act === 'documents.content' ||
    act === 'enquiry.getnextnumbers' ||
    act === 'settings.previewnextbillnumber' ||
    act === 'reporting.inspectschemas' ||
    act === 'sync.changes' ||
    act === 'billpayment.ageing' ||
    act === 'dashboard.summary' ||
    act === 'vehicles.alerts' ||
    act === 'vendor.trips' ||
    act === 'vendor.report' ||
    act.startsWith('export.') ||
    act.startsWith('backup.verify') ||
    act.startsWith('operations.')
  ) {
    return true;
  }
  return (
    act.endsWith('.list') ||
    act.endsWith('.get') ||
    act.endsWith('.lookup') ||
    act.endsWith('.bootstrap') ||
    act.endsWith('.pending')
  );
}

/**
 * Server-side helper function to invoke Google Apps Script Web App
 * STRICT RULE R5: Only invoked from Next.js server Route Handlers under /web/app/api/**.
 */
export async function callAppsScript<TResult = unknown, TPayload = unknown>(
  action: string,
  payload?: TPayload,
  sessionToken?: string | null
): Promise<ApiResponse<TResult>> {
  // Resolve server-only environment variable (never accept NEXT_PUBLIC_* for backend URL)
  const rawUrl =
    process.env.APPS_SCRIPT_EXEC_URL ||
    process.env.APPSCRIPT_EXEC_URL ||
    process.env.APPS_SCRIPT_URL ||
    process.env.APPSCRIPT_URL;

  let execUrl = rawUrl ? rawUrl.trim().replace(/^["']|["']$/g, '') : '';
  // Ensure trailing slashes are trimmed
  execUrl = execUrl.replace(/\/+$/, '');

  const rawSecret =
    process.env.APPS_SCRIPT_SHARED_SECRET ||
    process.env.APPSCRIPT_SHARED_SECRET ||
    process.env.SHARED_SECRET;
  const sharedSecret = rawSecret ? rawSecret.trim().replace(/^["']|["']$/g, '') : '';

  if (!execUrl) {
    return {
      success: false,
      data: null,
      message: 'Server Configuration Error: APPS_SCRIPT_EXEC_URL is not configured in environment variables.',
      errors: [{ message: 'Missing APPS_SCRIPT_EXEC_URL environment variable' }],
    };
  }

  const requestBody = JSON.stringify({
    action,
    payload: payload || {},
    sessionToken: sessionToken || null,
    secret: sharedSecret || '',
  });

  let lastError: unknown = null;
  const maxAttempts = isRetryableAppsScriptCall(action, payload) ? 3 : 1;
  const backoffDelays = [1500, 3000];
  const TOTAL_DEADLINE_MS = 52000; // Single wall-clock deadline below Vercel functions.maxDuration (60s)
  const actLower = String(action || '').trim().toLowerCase();
  const isHeavySagaAction =
    actLower === 'bill.create' ||
    actLower === 'bill.process' ||
    actLower === 'bill.update' ||
    actLower === 'bill.deletedraft' ||
    actLower === 'enquiry.delete' ||
    actLower === 'generalexpense.delete' ||
    actLower === 'loadingexpense.delete' ||
    actLower === 'billpayment.delete' ||
    actLower === 'vendorpayment.delete' ||
    actLower === 'trashbin.restore' ||
    actLower === 'trashbin.purge' ||
    actLower.startsWith('backup.') ||
    actLower.startsWith('reports.sync') ||
    actLower.startsWith('export.');
  // Measured live on Staging @63: bill.create=23.2s, bill.process=20.3s.
  // Give heavy sagas up to 35s per attempt (still under the 52s total deadline & 60s Vercel cap)
  // while keeping 20s fail-fast on lightweight calls like auth.me / health.
  const PER_ATTEMPT_TIMEOUT_MS = isHeavySagaAction ? 35000 : 20000;
  const MIN_RETRY_REMAINING_MS = 5000; // Do not start a retry when <5s remain
  const deadlineAt = Date.now() + TOTAL_DEADLINE_MS;

  const fetchWithAttemptTimeout = async (url: string, init: RequestInit): Promise<Response> => {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      throw new Error(`Apps Script deadline exceeded (${TOTAL_DEADLINE_MS}ms)`);
    }
    const timeoutMs = Math.min(PER_ATTEMPT_TIMEOUT_MS, remainingMs);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Apps Script request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    try {
      return await fetch(url, {
        ...init,
        cache: 'no-store',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  const canRetry = (attempt: number): boolean => {
    if (attempt >= maxAttempts) return false;
    const delayMs = backoffDelays[attempt - 1] ?? 1500;
    const remainingMs = deadlineAt - Date.now();
    return remainingMs >= MIN_RETRY_REMAINING_MS && remainingMs - delayMs >= MIN_RETRY_REMAINING_MS;
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (Date.now() >= deadlineAt) {
      lastError = lastError || new Error(`Apps Script deadline exceeded (${TOTAL_DEADLINE_MS}ms)`);
      break;
    }

    try {
      // Send POST with automatic redirect follow (uncached, bounded by remaining deadline)
      let response = await fetchWithAttemptTimeout(execUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tms-proxy-secret': sharedSecret || '',
        },
        body: requestBody,
        redirect: 'follow',
      });

      // If manual redirect is returned for any reason, follow location without caching
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (location) {
          response = await fetchWithAttemptTimeout(location, {
            method: 'GET',
            redirect: 'follow',
          });
        }
      }

      let text = await response.text();

      // Check if response is HTML (Google authorization prompt or 404 page during warm-up)
      if (text.includes('<html') || text.includes('<!DOCTYPE html>')) {
        if (response.status === 404 || text.includes('404 Not Found') || text.includes('The requested URL was not found')) {
          if (canRetry(attempt)) {
            await new Promise((r) => setTimeout(r, backoffDelays[attempt - 1]));
            continue;
          }
          return {
            success: false,
            data: null,
            message: 'Apps Script endpoint returned 404 after retries. The web app deployment may be warming up or temporarily unreachable.',
            errors: [{ code: 'APPS_SCRIPT_404', message: 'Apps Script Web App 404 response' }],
          };
        }

        if (response.status === 401 || text.includes('accounts.google.com') || text.includes('Sign in')) {
          return {
            success: false,
            data: null,
            message: 'Apps Script requires authentication. Ensure the Web App is deployed with "Who has access: Anyone".',
            errors: [{ code: 'APPS_SCRIPT_AUTH_ERROR', message: 'Access denied: authorization required' }],
          };
        }
      }

      // Parse JSON response
      try {
        const jsonResult = JSON.parse(text) as ApiResponse<TResult>;
        return jsonResult;
      } catch (parseErr) {
        if (canRetry(attempt)) {
          await new Promise((r) => setTimeout(r, backoffDelays[attempt - 1]));
          continue;
        }
        return {
          success: false,
          data: null,
          message: 'Received invalid response from Google Apps Script backend.',
          errors: [{ code: 'INVALID_JSON_RESPONSE', message: text.substring(0, 300) }],
        };
      }
    } catch (error: unknown) {
      lastError = error;
      if (canRetry(attempt)) {
        await new Promise((r) => setTimeout(r, backoffDelays[attempt - 1]));
        continue;
      }
      break;
    }
  }

  const errorMessage = lastError instanceof Error ? lastError.message : 'Unknown communication error';
  const lowerMsg = errorMessage.toLowerCase();
  const isTimeout =
    lowerMsg.includes('timed out') ||
    lowerMsg.includes('timeout') ||
    lowerMsg.includes('deadline exceeded') ||
    (lastError instanceof Error && lastError.name === 'AbortError');
  const errorCode = isTimeout ? 'APPS_SCRIPT_TIMEOUT' : 'BACKEND_CONNECTION_ERROR';
  return {
    success: false,
    data: null,
    message: `Failed to communicate with Google Apps Script backend: ${errorMessage}`,
    errors: [{ message: errorMessage, code: errorCode }],
  };
}
