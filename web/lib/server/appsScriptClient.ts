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
    code === 'INTERNAL_ERROR' ||
    code === 'LEDGER_UNAVAILABLE' ||
    code === 'LEDGER_CORRUPT' ||
    code === 'JOURNAL_UNAVAILABLE' ||
    code === 'JOURNAL_CORRUPT' ||
    code === 'SECURITY_MISCONFIGURATION' ||
    code === 'BACKEND_CONNECTION_ERROR' ||
    code === 'INVALID_JSON_RESPONSE' ||
    code === 'APPS_SCRIPT_404' ||
    msg.includes('unexpected server error') ||
    msg.includes('configuration error') ||
    msg.includes('failed to communicate with google apps script') ||
    msg.includes('failed to connect to google sheet')
  ) {
    return 500;
  }

  return 400;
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
  // Resolve environment variable across multiple standard naming patterns
  const rawUrl =
    process.env.APPS_SCRIPT_EXEC_URL ||
    process.env.NEXT_PUBLIC_APPS_SCRIPT_EXEC_URL ||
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
  const maxAttempts = 4;
  const backoffDelays = [2000, 4000, 8000];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      // Send POST with automatic redirect follow
      let response = await fetch(execUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tms-proxy-secret': sharedSecret || '',
        },
        body: requestBody,
        redirect: 'follow',
        signal: AbortSignal.timeout ? AbortSignal.timeout(120000) : undefined,
      });

      // If manual redirect is returned for any reason, follow location
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (location) {
          response = await fetch(location, {
            method: 'GET',
            redirect: 'follow',
            signal: AbortSignal.timeout ? AbortSignal.timeout(120000) : undefined,
          });
        }
      }

      let text = await response.text();

      // Check if response is HTML (Google authorization prompt or 404 page during warm-up)
      if (text.includes('<html') || text.includes('<!DOCTYPE html>')) {
        if (response.status === 404 || text.includes('404 Not Found') || text.includes('The requested URL was not found')) {
          if (attempt < maxAttempts) {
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
        if (attempt < maxAttempts) {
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
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, backoffDelays[attempt - 1]));
        continue;
      }
      break;
    }
  }

  const errorMessage = lastError instanceof Error ? lastError.message : 'Unknown communication error';
  return {
    success: false,
    data: null,
    message: `Failed to communicate with Google Apps Script backend: ${errorMessage}`,
    errors: [{ message: errorMessage, code: 'BACKEND_CONNECTION_ERROR' }],
  };
}
