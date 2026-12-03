import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import {
  getCachedCompanies,
  invalidateMasterCache,
  isMasterCacheStale,
  MASTER_CACHE_TTL_MS,
} from './masterCache';

vi.mock('axios');

describe('Phase 10 Reference-Only MasterCache', () => {
  beforeEach(() => {
    invalidateMasterCache();
    vi.clearAllMocks();
  });

  it('caches reference lookups on hit and respects TTL expiration', async () => {
    (axios.get as any).mockResolvedValueOnce({
      data: { success: true, data: { items: [{ id: 'CMP-1', name: 'Acme' }] } },
    });

    const first = await getCachedCompanies();
    expect(first).toHaveLength(1);
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(isMasterCacheStale('companies')).toBe(false);

    // Second call hits cache without network
    const second = await getCachedCompanies();
    expect(second).toHaveLength(1);
    expect(axios.get).toHaveBeenCalledTimes(1);

    // Beyond TTL -> marked stale
    expect(isMasterCacheStale('companies', Date.now() + MASTER_CACHE_TTL_MS + 1)).toBe(true);

    // Local invalidation clears cache
    invalidateMasterCache('companies');
    expect(isMasterCacheStale('companies')).toBe(true);
  });
});
