import axios from 'axios';

/**
 * Frontend Axios client instance
 * STRICT RULE R5: Always calls Next.js's own /api routes, NEVER Apps Script directly.
 */
export const apiClient = axios.create({
  baseURL: '/api',
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 120000, // 120s timeout to allow for Google Apps Script cold starts & spreadsheet writes
});

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    // Standard error formatting
    if (error.response?.status === 401 && typeof window !== 'undefined') {
      const isAuthEndpoint = error.config?.url?.includes('/auth/me');
      // Only redirect on primary auth check failure
      if (isAuthEndpoint && !window.location.pathname.startsWith('/login')) {
        if (unauthorizedHandler) {
          unauthorizedHandler();
        } else {
          window.location.replace('/login');
        }
      }
    }
    return Promise.reject(error);
  }
);

export default apiClient;
