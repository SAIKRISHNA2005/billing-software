import axios from 'axios';

/**
 * Phase 10: Reference-Only Browser-Local Master Data Cache
 * - Used strictly for UI dropdown/reference lookups (never authoritative for protected mutations).
 * - Backend always validates authoritative master records during protected mutations.
 * - Browser-local invalidation only clears this browser tab's cache (does not sync other users' browsers).
 */

export const MASTER_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

interface CacheEntry {
  items: Array<{ id: string; name: string; [key: string]: any }>;
  cachedAt: number;
}

interface MasterCacheStore {
  companies: CacheEntry | null;
  clients: CacheEntry | null;
  vendors: CacheEntry | null;
}

const cacheStore: MasterCacheStore = {
  companies: null,
  clients: null,
  vendors: null,
};

export function isMasterCacheStale(entity: 'companies' | 'clients' | 'vendors', nowMs = Date.now()): boolean {
  const entry = cacheStore[entity];
  if (!entry) return true;
  return nowMs - entry.cachedAt >= MASTER_CACHE_TTL_MS;
}

export async function getCachedCompanies(forceRefresh = false) {
  if (!forceRefresh && !isMasterCacheStale('companies') && cacheStore.companies) {
    return cacheStore.companies.items;
  }
  try {
    const res = await axios.get('/api/master/companies?limit=100');
    if (res.data?.success && res.data.data?.items) {
      cacheStore.companies = { items: res.data.data.items, cachedAt: Date.now() };
      return cacheStore.companies.items;
    }
  } catch (err) {
    console.error('[MasterCache] Failed to load companies:', err);
  }
  return cacheStore.companies ? cacheStore.companies.items : [];
}

export async function getCachedClients(forceRefresh = false) {
  if (!forceRefresh && !isMasterCacheStale('clients') && cacheStore.clients) {
    return cacheStore.clients.items;
  }
  try {
    const res = await axios.get('/api/master/clients?limit=100');
    if (res.data?.success && res.data.data?.items) {
      cacheStore.clients = { items: res.data.data.items, cachedAt: Date.now() };
      return cacheStore.clients.items;
    }
  } catch (err) {
    console.error('[MasterCache] Failed to load clients:', err);
  }
  return cacheStore.clients ? cacheStore.clients.items : [];
}

export async function getCachedVendors(forceRefresh = false) {
  if (!forceRefresh && !isMasterCacheStale('vendors') && cacheStore.vendors) {
    return cacheStore.vendors.items;
  }
  try {
    const res = await axios.get('/api/master/vendors?limit=100');
    if (res.data?.success && res.data.data?.items) {
      cacheStore.vendors = { items: res.data.data.items, cachedAt: Date.now() };
      return cacheStore.vendors.items;
    }
  } catch (err) {
    console.error('[MasterCache] Failed to load vendors:', err);
  }
  return cacheStore.vendors ? cacheStore.vendors.items : [];
}

export function setCachedCompanies(companies: Array<{ id: string; name: string; [key: string]: any }>) {
  if (Array.isArray(companies) && companies.length > 0) {
    cacheStore.companies = { items: companies, cachedAt: Date.now() };
  }
}

export function setCachedClients(clients: Array<{ id: string; name: string; [key: string]: any }>) {
  if (Array.isArray(clients) && clients.length > 0) {
    cacheStore.clients = { items: clients, cachedAt: Date.now() };
  }
}

export function invalidateMasterCache(entity?: 'companies' | 'clients' | 'vendors') {
  if (!entity) {
    cacheStore.companies = null;
    cacheStore.clients = null;
    cacheStore.vendors = null;
  } else {
    cacheStore[entity] = null;
  }
}
