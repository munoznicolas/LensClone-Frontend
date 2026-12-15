import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import {
  DICTIONARY_CACHE_TTL_MS,
  DictionarySyncService,
} from './dictionary-sync.service';
import { PriceApiService } from '../../backend/price-api.service';
import { DictionaryMatcherService } from './dictionary-matcher.service';

describe('DictionarySyncService', () => {
  let service: DictionarySyncService;
  let priceApiMock: {
    getTargetItems: ReturnType<typeof vi.fn>;
    getHeaderDictionary: ReturnType<typeof vi.fn>;
    getQuantityDictionary: ReturnType<typeof vi.fn>;
  };

  let store: Record<string, string>;

  beforeEach(() => {
    store = {};
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key in store ? store[key] : null),
      setItem: (key: string, val: string) => {
        store[key] = val;
      },
      removeItem: (key: string) => {
        delete store[key];
      },
      clear: () => {
        store = {};
      },
    });
    priceApiMock = {
      getTargetItems: vi.fn().mockReturnValue(of([{ name: 'TOMATE', aliases: ['TOMATE'], categories: [] }])),
      getHeaderDictionary: vi.fn().mockReturnValue(of([{ category: 'OFERTA', aliases: ['OFERTA'] }])),
      getQuantityDictionary: vi.fn().mockReturnValue(of([{ quantity: 1, unit: 'kg', aliases: ['1KG'] }])),
    };

    TestBed.configureTestingModule({
      providers: [
        DictionarySyncService,
        DictionaryMatcherService,
        { provide: PriceApiService, useValue: priceApiMock },
      ],
    });
    service = TestBed.inject(DictionarySyncService);
  });

  it('should cache headers and quantities for 1 week', async () => {
    await service.loadAll();
    expect(priceApiMock.getHeaderDictionary).toHaveBeenCalledTimes(1);
    expect(priceApiMock.getQuantityDictionary).toHaveBeenCalledTimes(1);

    // Second call uses localStorage cache for headers & quantities
    await service.loadAll();
    expect(priceApiMock.getTargetItems).toHaveBeenCalledTimes(2);
    expect(priceApiMock.getHeaderDictionary).toHaveBeenCalledTimes(1);
    expect(priceApiMock.getQuantityDictionary).toHaveBeenCalledTimes(1);
  });

  it('should refetch headers and quantities after 1-week TTL expires', async () => {
    await service.loadAll();
    const expired = JSON.stringify({
      cachedAt: Date.now() - DICTIONARY_CACHE_TTL_MS - 1000,
      data: [{ category: 'OLD', aliases: ['OLD'] }],
    });
    localStorage.setItem('lensclone_dict_headers_v1', expired);

    await service.loadAll();
    expect(priceApiMock.getHeaderDictionary).toHaveBeenCalledTimes(2);
  });
});
