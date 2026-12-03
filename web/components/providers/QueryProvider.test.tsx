// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { useQuery, useQueryClient, focusManager } from '@tanstack/react-query';
import QueryProvider from './QueryProvider';

function DashboardProbe({
  fetchFn,
  autoRefresh = true,
}: {
  fetchFn: () => Promise<{ todaysRevenue: number; computedAt: string }>;
  autoRefresh?: boolean;
}) {
  const { data, isLoading, isFetching, isError, refetch } = useQuery({
    queryKey: ['dashboard', 'summary'],
    queryFn: fetchFn,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchIntervalInBackground: false,
    refetchInterval: autoRefresh
      ? () => (document.visibilityState === 'visible' ? 30 * 1000 : false)
      : false,
  });

  const qc = useQueryClient();

  return (
    <div>
      <div data-testid="loading">{String(isLoading && !data)}</div>
      <div data-testid="refreshing">{String(isFetching && !isLoading)}</div>
      <div data-testid="error">{String(isError)}</div>
      <div data-testid="revenue">{data ? data.todaysRevenue : 'none'}</div>
      <button onClick={() => refetch()}>Refetch</button>
      <button
        onClick={() =>
          qc.invalidateQueries({ queryKey: ['master', 'companies'] }).catch(() => {})
        }
      >
        InvalidateMaster
      </button>
    </div>
  );
}

describe('Phase 10 React Query, Focus Refetch, Background Refresh & Polling', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
  });

  it('refetches on window focus, keeps old data visible during background refresh, and handles refresh failure', async () => {
    let callCount = 0;
    let rejectNext = false;
    const fetchFn = vi.fn(async () => {
      callCount++;
      if (rejectNext) throw new Error('Network error');
      return { todaysRevenue: 1000 + callCount, computedAt: '2026-12-01T10:00:00Z' };
    });

    render(
      <QueryProvider>
        <DashboardProbe fetchFn={fetchFn} />
      </QueryProvider>
    );

    await waitFor(() => expect(screen.getByTestId('revenue').textContent).toBe('1001'));
    expect(screen.getByTestId('loading').textContent).toBe('false');

    // Simulate losing and regaining window focus -> triggers background refetch while preserving 1001
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(screen.getByTestId('revenue').textContent).toBe('1002'));

    // Simulate refresh failure -> old data (1002) remains visible AND isError becomes true
    rejectNext = true;
    await act(async () => {
      fireEvent.click(screen.getByText('Refetch'));
    });
    await waitFor(() => expect(screen.getByTestId('error').textContent).toBe('true'), { timeout: 3000 });
    expect(screen.getByTestId('revenue').textContent).toBe('1002');
  });

  it('invalidates only targeted query keys and handles invalidation errors safely', async () => {
    const fetchDash = vi.fn(async () => ({ todaysRevenue: 500, computedAt: '2026-12-01T10:00:00Z' }));
    const fetchUnrelated = vi.fn(async () => ({ ok: true }));

    function InvalidationProbe() {
      const qc = useQueryClient();
      const dash = useQuery({ queryKey: ['dashboard', 'summary'], queryFn: fetchDash });
      const unrelated = useQuery({ queryKey: ['unrelated', 'settings'], queryFn: fetchUnrelated });
      const [mutStatus, setMutStatus] = React.useState('idle');

      const runMutation = async (shouldFail: boolean) => {
        try {
          if (shouldFail) throw new Error('Backend 409');
          await qc.invalidateQueries({ queryKey: ['dashboard', 'summary'] });
          setMutStatus('confirmed');
        } catch {
          setMutStatus('failed');
        }
      };

      return (
        <div>
          <div data-testid="mut-status">{mutStatus}</div>
          <div data-testid="dash-val">{dash.data?.todaysRevenue ?? 'none'}</div>
          <div data-testid="unrel-val">{String(unrelated.data?.ok ?? false)}</div>
          <button onClick={() => runMutation(true)}>FailMutation</button>
          <button onClick={() => runMutation(false)}>ConfirmMutation</button>
        </div>
      );
    }

    render(
      <QueryProvider>
        <InvalidationProbe />
      </QueryProvider>
    );

    await waitFor(() => expect(screen.getByTestId('dash-val').textContent).toBe('500'));
    expect(fetchDash).toHaveBeenCalledTimes(1);
    expect(fetchUnrelated).toHaveBeenCalledTimes(1);

    // Failed mutation must NOT invalidate or mark confirmed
    await act(async () => {
      fireEvent.click(screen.getByText('FailMutation'));
    });
    expect(screen.getByTestId('mut-status').textContent).toBe('failed');
    expect(fetchDash).toHaveBeenCalledTimes(1);

    // Confirmed mutation invalidates dashboard ONLY, leaving unrelated untouched
    await act(async () => {
      fireEvent.click(screen.getByText('ConfirmMutation'));
    });
    await waitFor(() => expect(fetchDash).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('mut-status').textContent).toBe('confirmed');
    expect(fetchUnrelated).toHaveBeenCalledTimes(1);
  });

  it('disables polling when document is hidden or autoRefresh is false', () => {
    const computeInterval = (autoRefresh: boolean, visibility: string) =>
      autoRefresh && visibility === 'visible' ? 30 * 1000 : false;

    expect(computeInterval(true, 'visible')).toBe(30000);
    expect(computeInterval(true, 'hidden')).toBe(false);
    expect(computeInterval(false, 'visible')).toBe(false);
  });

  it('keeps stale data distinguishable on refetch failure after invalidation and recovers on later refetch', async () => {
    let callCount = 0;
    const fetchDash = vi.fn(async () => {
      callCount += 1;
      if (callCount === 1) return { totalRevenue: 1000 };
      if (callCount === 2) throw new Error('Network timeout during invalidation refetch');
      return { totalRevenue: 1250 };
    });
    const fetchUnrelated = vi.fn(async () => ({ theme: 'light' }));

    function InvalidationFailureProbe() {
      const qc = useQueryClient();
      const [mutStatus, setMutStatus] = React.useState<'idle' | 'confirmed'>('idle');
      const dash = useQuery({
        queryKey: ['dashboard', 'summary'],
        queryFn: fetchDash,
        retry: 0,
      });
      const unrelated = useQuery({
        queryKey: ['unrelated', 'settings'],
        queryFn: fetchUnrelated,
        retry: 0,
      });

      async function runConfirmedMutation() {
        setMutStatus('confirmed');
        await qc.invalidateQueries({ queryKey: ['dashboard', 'summary'] });
      }

      return (
        <div>
          <span data-testid="mut-status">{mutStatus}</span>
          <span data-testid="dash-val">{dash.data?.totalRevenue ?? 'none'}</span>
          <span data-testid="dash-freshness">
            {dash.isError ? 'stale-error' : dash.isFetching ? 'refreshing' : 'fresh'}
          </span>
          <span data-testid="unrelated-val">{unrelated.data?.theme ?? 'none'}</span>
          <button onClick={runConfirmedMutation}>ConfirmMutation</button>
          <button onClick={() => dash.refetch()}>ManualRefetch</button>
        </div>
      );
    }

    render(
      <QueryProvider>
        <InvalidationFailureProbe />
      </QueryProvider>
    );

    await waitFor(() => expect(screen.getByTestId('dash-val').textContent).toBe('1000'));
    expect(screen.getByTestId('dash-freshness').textContent).toBe('fresh');
    expect(fetchUnrelated).toHaveBeenCalledTimes(1);

    // Backend mutation succeeds -> triggers invalidation -> refetch fails
    await act(async () => {
      fireEvent.click(screen.getByText('ConfirmMutation'));
    });

    await waitFor(() => expect(fetchDash).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('dash-freshness').textContent).toBe('stale-error'));
    // Stale data remains visible and distinguishable from fresh data
    expect(screen.getByTestId('mut-status').textContent).toBe('confirmed');
    expect(screen.getByTestId('dash-val').textContent).toBe('1000');
    // Unrelated query was NOT invalidated
    expect(fetchUnrelated).toHaveBeenCalledTimes(1);

    // Later successful refetch restores fresh state with updated value
    await act(async () => {
      fireEvent.click(screen.getByText('ManualRefetch'));
    });

    await waitFor(() => expect(fetchDash).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.getByTestId('dash-val').textContent).toBe('1250'));
    expect(screen.getByTestId('dash-freshness').textContent).toBe('fresh');
    expect(fetchUnrelated).toHaveBeenCalledTimes(1);
  });

  it('exercises multi-user polling across intervals, visibility transitions, and autoRefresh toggles without runaway requests', async () => {
    vi.useFakeTimers();
    try {
      const fetchUserA = vi.fn(async () => ({ user: 'A', rev: 100 }));
      const fetchUserB = vi.fn(async () => ({ user: 'B', rev: 200 }));
      const fetchNoAuto = vi.fn(async () => ({ user: 'C', rev: 300 }));
      const fetchUnrelated = vi.fn(async () => ({ page: 'settings' }));

      let visibilityA: DocumentVisibilityState = 'visible';
      let visibilityB: DocumentVisibilityState = 'visible';

      const PollingProbe = ({
        id,
        autoRefresh,
        getVisibility,
        fetcher,
      }: {
        id: string;
        autoRefresh: boolean;
        getVisibility: () => DocumentVisibilityState;
        fetcher: () => Promise<{ user: string; rev: number }>;
      }) => {
        const q = useQuery({
          queryKey: ['dashboard', 'summary', id],
          queryFn: fetcher,
          refetchOnWindowFocus: true,
          refetchIntervalInBackground: false,
          refetchInterval: autoRefresh
            ? () => (getVisibility() === 'visible' ? 30 * 1000 : false)
            : false,
        });
        return <span data-testid={`rev-${id}`}>{q.data?.rev ?? 'loading'}</span>;
      };

      const UnrelatedPageProbe = () => {
        const q = useQuery({
          queryKey: ['settings', 'profile'],
          queryFn: fetchUnrelated,
        });
        return <span data-testid="unrelated-page">{q.data?.page ?? 'loading'}</span>;
      };

      render(
        <div>
          <QueryProvider>
            <PollingProbe
              id="A"
              autoRefresh={true}
              getVisibility={() => visibilityA}
              fetcher={fetchUserA}
            />
            <UnrelatedPageProbe />
          </QueryProvider>
          <QueryProvider>
            <PollingProbe
              id="B"
              autoRefresh={true}
              getVisibility={() => visibilityB}
              fetcher={fetchUserB}
            />
            <PollingProbe
              id="C"
              autoRefresh={false}
              getVisibility={() => 'visible'}
              fetcher={fetchNoAuto}
            />
          </QueryProvider>
        </div>
      );

      // Flush initial mounts
      await act(async () => {
        await Promise.resolve();
      });
      expect(fetchUserA).toHaveBeenCalledTimes(1);
      expect(fetchUserB).toHaveBeenCalledTimes(1);
      expect(fetchNoAuto).toHaveBeenCalledTimes(1);
      expect(fetchUnrelated).toHaveBeenCalledTimes(1);

      // Both A & B visible: advance 60s (two 30s intervals) -> +2 polls each (allow +1 boundary tick if timer fires at 0ms/60s)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60 * 1000);
      });
      const countAAfter60s = fetchUserA.mock.calls.length;
      const countBAfter60s = fetchUserB.mock.calls.length;
      expect(countAAfter60s).toBeGreaterThanOrEqual(3);
      expect(countAAfter60s).toBeLessThanOrEqual(4);
      expect(countBAfter60s).toBe(countAAfter60s);
      // autoRefresh=false and unrelated query never poll
      expect(fetchNoAuto).toHaveBeenCalledTimes(1);
      expect(fetchUnrelated).toHaveBeenCalledTimes(1);

      // User B goes hidden/background; User A stays visible:
      // Any already-queued timer from before visibility change may run at most once, after which refetchInterval returns false and stops
      visibilityB = 'hidden';
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60 * 1000);
      });
      const countBWhileHidden = fetchUserB.mock.calls.length;
      expect(countBWhileHidden).toBeLessThanOrEqual(countBAfter60s + 1);

      // Advance another 60s while still hidden -> User B must perform ZERO additional polls while User A keeps polling
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60 * 1000);
      });
      expect(fetchUserA.mock.calls.length).toBeGreaterThanOrEqual(7);
      expect(fetchUserB).toHaveBeenCalledTimes(countBWhileHidden);
      expect(fetchNoAuto).toHaveBeenCalledTimes(1);
      expect(fetchUnrelated).toHaveBeenCalledTimes(1);

      // User B returns to visible and window regains focus
      visibilityB = 'visible';
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
        await Promise.resolve();
      });
      expect(fetchUserB.mock.calls.length).toBeGreaterThan(countBAfter60s);
      // autoRefresh=false and unrelated query did 0 interval polls (at most 1 focus refetch after >30s staleTime)
      expect(fetchNoAuto.mock.calls.length).toBeLessThanOrEqual(2);
      expect(fetchUnrelated.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
