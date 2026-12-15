import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  HeaderDictionaryEntryDto,
  PriceApiService,
  QuantityDictionaryEntryDto,
  TargetItemDto,
} from '../../backend/price-api.service';
import { DictionaryMatcherService, DictionaryPayload } from './dictionary-matcher.service';

export const DICTIONARY_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 1 week

const HEADERS_CACHE_KEY = 'lensclone_dict_headers_v1';
const QUANTITIES_CACHE_KEY = 'lensclone_dict_quantities_v1';

interface CachedEntry<T> {
  cachedAt: number;
  data: T;
}

@Injectable({
  providedIn: 'root',
})
export class DictionarySyncService {
  private readonly priceApi = inject(PriceApiService, { optional: true });
  private readonly dictionaryMatcher = inject(DictionaryMatcherService, { optional: true });

  async loadAll(forceRefreshStatic = false): Promise<DictionaryPayload> {
    if (!this.priceApi) {
      throw new Error('PriceApiService is unavailable; cannot load dictionaries.');
    }

    const [targetItems, headers, quantities] = await Promise.all([
      firstValueFrom(this.priceApi.getTargetItems()),
      this.loadHeaders(forceRefreshStatic),
      this.loadQuantities(forceRefreshStatic),
    ]);

    const payload: DictionaryPayload = { targetItems, headers, quantities };
    this.dictionaryMatcher?.setDictionaries(payload);
    return payload;
  }

  async loadHeaders(forceRefresh = false): Promise<HeaderDictionaryEntryDto[]> {
    if (!forceRefresh) {
      const cached = this.readCache<HeaderDictionaryEntryDto[]>(HEADERS_CACHE_KEY);
      if (cached !== null) {
        return cached;
      }
    }

    if (!this.priceApi) {
      throw new Error('PriceApiService is unavailable; cannot load header dictionary.');
    }

    const fresh = await firstValueFrom(this.priceApi.getHeaderDictionary());
    this.writeCache(HEADERS_CACHE_KEY, fresh);
    return fresh;
  }

  async loadQuantities(forceRefresh = false): Promise<QuantityDictionaryEntryDto[]> {
    if (!forceRefresh) {
      const cached = this.readCache<QuantityDictionaryEntryDto[]>(QUANTITIES_CACHE_KEY);
      if (cached !== null) {
        return cached;
      }
    }

    if (!this.priceApi) {
      throw new Error('PriceApiService is unavailable; cannot load quantity dictionary.');
    }

    const fresh = await firstValueFrom(this.priceApi.getQuantityDictionary());
    this.writeCache(QUANTITIES_CACHE_KEY, fresh);
    return fresh;
  }

  invalidateStaticCaches(): void {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(HEADERS_CACHE_KEY);
    localStorage.removeItem(QUANTITIES_CACHE_KEY);
  }

  private readCache<T>(key: string): T | null {
    if (typeof localStorage === 'undefined') return null;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as CachedEntry<T>;
      if (typeof parsed.cachedAt !== 'number' || Date.now() - parsed.cachedAt > DICTIONARY_CACHE_TTL_MS) {
        localStorage.removeItem(key);
        return null;
      }
      return parsed.data;
    } catch {
      return null;
    }
  }

  private writeCache<T>(key: string, data: T): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const entry: CachedEntry<T> = { cachedAt: Date.now(), data };
      localStorage.setItem(key, JSON.stringify(entry));
    } catch {
      // Ignore storage quota errors
    }
  }
}
