import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PriceApiService, PriceRating } from './price-api.service';
import { HttpClient, HttpErrorResponse, HttpResponse } from '@angular/common/http';
import { SettingsService } from '../settings/settings.service';
import { IndexedDbService } from '../storage/indexed-db.service';
import { AuthService } from '../auth/auth.service';
import { GpsCoordinates, ProductOffer } from '../text-detection/types';
import { TestBed } from '@angular/core/testing';
import { of, throwError, firstValueFrom } from 'rxjs';
import { signal } from '@angular/core';

describe('PriceApiService', () => {
  let service: PriceApiService;
  let httpMock: any;
  let settingsMock: any;
  let idbMock: any;
  let authMock: any;

  const mockCoords: GpsCoordinates = {
    latitude: -34.5,
    longitude: -58.4,
    isApproximate: false,
  };

  beforeEach(() => {
    httpMock = {
      post: vi.fn(),
      get: vi.fn(),
      put: vi.fn(),
    };

    settingsMock = {
      backendApiUrl: signal('http://localhost:5000/api/v1/prices'),
      timeWindowDays: signal(14),
      radiusKm: signal(10),
      tolerancePercent: signal(5),
    };

    idbMock = {
      put: vi.fn().mockResolvedValue('ok'),
      getAll: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
    };

    const isAuthSignal = signal(false);
    const isAdminSignal = signal(false);
    const userSignal = signal<any>(null);

    authMock = {
      isAuthenticated: isAuthSignal,
      isAdmin: isAdminSignal,
      currentUser: userSignal,
      getIdToken: vi.fn().mockReturnValue('mock_google_id_token'),
    };

    TestBed.configureTestingModule({
      providers: [
        PriceApiService,
        { provide: HttpClient, useValue: httpMock },
        { provide: SettingsService, useValue: settingsMock },
        { provide: IndexedDbService, useValue: idbMock },
        { provide: AuthService, useValue: authMock },
      ],
    });

    service = TestBed.inject(PriceApiService);
  });

  it('should allow comparePrice for guest users without authentication', async () => {
    const mockResponse = {
      productName: 'YERBA MATE',
      currentPrice: 2400,
      averagePrice: 2400,
      minPrice: 2400,
      maxPrice: 2400,
      sampleCount: 1,
      rating: PriceRating.Average,
      radiusKm: 10,
      timeWindowDays: 14,
      tolerancePercent: 5,
    };
    httpMock.post.mockReturnValue(of(mockResponse));

    const result = await firstValueFrom(
      service.comparePrice('YERBA MATE', 2400, mockCoords)
    );

    expect(result).toEqual(mockResponse);
    expect(httpMock.post).toHaveBeenCalledWith(
      'http://localhost:5000/api/v1/prices/compare',
      expect.objectContaining({
        productName: 'YERBA MATE',
        price: 2400,
      })
    );
  });

  it('should reject submitPrice for guest (unauthenticated) users and avoid HTTP call', async () => {
    const offer: ProductOffer = {
      id: 'off-1',
      product: 'LECHE 1L',
      price: '$1200',
      boundingBox: { x: 0, y: 0, width: 100, height: 50 },
      confidence: 0.95,
      detections: [],
    };

    const result = await firstValueFrom(
      service.submitPrice(offer, mockCoords)
    );

    expect(result).toBeNull();
    expect(httpMock.post).not.toHaveBeenCalled();
  });

  it('should allow submitPrice when user is logged in with Google', async () => {
    authMock.isAuthenticated.set(true);
    authMock.currentUser.set({
      id: 'google_user_777',
      name: 'Alex Rivera',
      email: 'alex@gmail.com',
    });

    const mockResponse = {
      success: true,
      message: 'Recorded',
      submissionId: 'sub_123',
    };
    httpMock.post.mockReturnValue(of(mockResponse));

    const offer: ProductOffer = {
      id: 'off-2',
      product: 'TOMATE 1KG',
      price: '$1800',
      quantity: { quantity: 1, unit: 'kg' },
      boundingBox: { x: 0, y: 0, width: 100, height: 50 },
      confidence: 0.98,
      detections: [],
    };

    const result = await firstValueFrom(
      service.submitPrice(offer, mockCoords)
    );

    expect(result).toEqual(mockResponse);
    expect(httpMock.post).toHaveBeenCalledWith(
      'http://localhost:5000/api/v1/prices/submit',
      expect.objectContaining({
        productName: 'TOMATE 1KG',
        price: 1800,
        deviceId: 'usr_google_user_777',
      })
    );
  });

  it('should NOT queue offline submission when backend returns 401 or 403', async () => {
    authMock.isAuthenticated.set(true);
    authMock.currentUser.set({
      id: 'google_user_777',
      name: 'Alex Rivera',
      email: 'alex@gmail.com',
    });

    const offer: ProductOffer = {
      id: 'off-3',
      product: 'PAN 1KG',
      price: '$1500',
      boundingBox: { x: 0, y: 0, width: 100, height: 50 },
      confidence: 0.95,
      detections: [],
    };

    for (const status of [401, 403]) {
      httpMock.post.mockReturnValue(throwError(() => new HttpErrorResponse({ status })));
      const result = await firstValueFrom(service.submitPrice(offer, mockCoords));
      expect(result).toBeNull();
    }

    expect(idbMock.put).not.toHaveBeenCalled();
  });

  it('should reject syncCarrefour for non-admin users without making an HTTP call', async () => {
    authMock.isAdmin.set(false);

    await expect(firstValueFrom(service.syncCarrefour())).rejects.toThrow('Admin access required.');
    expect(httpMock.post).not.toHaveBeenCalled();
  });

  it('should POST custom options to /api/v1/stores/sync/carrefour and map 200 OK to completed mode', async () => {
    authMock.isAdmin.set(true);
    const mockResult = {
      storesDiscovered: 4,
      storesSynced: 2,
      productsUpserted: 10,
      observationsCreated: 20,
      errors: [],
      duration: '00:00:03.1000000',
    };
    httpMock.post.mockReturnValue(of(new HttpResponse({ status: 200, body: mockResult })));

    const opts = {
      province: 'MZA',
      targetItems: ['TOMATE', 'PAPA'],
      maxResultsPerItem: 5,
      targetCategories: ['frutas-y-verduras'],
    };
    const result = await firstValueFrom(service.syncCarrefour(opts));

    expect(result).toEqual({ mode: 'completed', result: mockResult });
    expect(httpMock.post).toHaveBeenCalledWith(
      'http://localhost:5000/api/v1/stores/sync/carrefour',
      opts,
      { observe: 'response' },
    );
  });

  it('should enforce admin guard and get/save Carrefour sync config', async () => {
    authMock.isAdmin.set(false);
    await expect(firstValueFrom(service.getCarrefourSyncConfig())).rejects.toThrow('Admin access required.');
    await expect(firstValueFrom(service.saveCarrefourSyncConfig({ province: 'CABA' }))).rejects.toThrow(
      'Admin access required.',
    );

    authMock.isAdmin.set(true);
    const cfg = {
      province: 'CBA',
      targetItems: ['TOMATE', 'ASADO'],
      maxResultsPerItem: 6,
      targetCategories: ['frutas-y-verduras'],
    };
    httpMock.get.mockReturnValue(of(cfg));
    httpMock.put.mockReturnValue(of(cfg));

    expect(await firstValueFrom(service.getCarrefourSyncConfig())).toEqual(cfg);
    expect(httpMock.get).toHaveBeenCalledWith('http://localhost:5000/api/v1/stores/sync/carrefour/config');

    expect(await firstValueFrom(service.saveCarrefourSyncConfig(cfg))).toEqual(cfg);
    expect(httpMock.put).toHaveBeenCalledWith('http://localhost:5000/api/v1/stores/sync/carrefour/config', cfg);
  });

  it('should map 202 Accepted from /api/v1/stores/sync/carrefour to queued mode with jobId', async () => {
    authMock.isAdmin.set(true);
    httpMock.post.mockReturnValue(
      of(
        new HttpResponse({
          status: 202,
          body: {
            jobId: 'job_abc',
            status: 'Queued',
            functionName: 'lensclone-carrefour-sync-production',
            message: 'Carrefour sync queued asynchronously.',
          },
        }),
      ),
    );

    const result = await firstValueFrom(service.syncCarrefour());
    expect(result).toEqual({
      mode: 'queued',
      jobId: 'job_abc',
      status: 'Queued',
      message: 'Carrefour sync queued asynchronously.',
    });
  });

  it('should enforce admin guard and fetch job status via getCarrefourSyncJob', async () => {
    authMock.isAdmin.set(false);
    await expect(firstValueFrom(service.getCarrefourSyncJob('job_abc'))).rejects.toThrow(
      'Admin access required.',
    );
    expect(httpMock.get).not.toHaveBeenCalled();

    authMock.isAdmin.set(true);
    const job = {
      jobId: 'job_abc',
      status: 'Completed',
      requestedAt: '2026-12-01T18:00:00Z',
      storesDiscovered: 3,
      storesSynced: 2,
      productsUpserted: 5,
      observationsCreated: 10,
      errors: [],
    };
    httpMock.get.mockReturnValue(of(job));

    const result = await firstValueFrom(service.getCarrefourSyncJob('job_abc'));
    expect(result).toEqual(job);
    expect(httpMock.get).toHaveBeenCalledWith(
      'http://localhost:5000/api/v1/stores/sync/carrefour/job_abc',
    );
  });

  it('should enforce admin guard and stream SSE progress, reconnect, and completion via streamCarrefourSyncJob', async () => {
    authMock.isAdmin.set(false);
    await expect(firstValueFrom(service.streamCarrefourSyncJob('job_sse'))).rejects.toThrow(
      'Admin access required.',
    );

    authMock.isAdmin.set(true);
    const encoder = new TextEncoder();
    const makeStream = (chunks: string[]) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(encoder.encode(chunk));
          }
          controller.close();
        },
      });

    const progressJob = {
      jobId: 'job_sse',
      status: 'Running',
      stage: 'SyncingCategories',
      currentCategory: 'carnes-y-pescados',
      completedCategories: 0,
      totalCategories: 2,
      progressPercent: 45,
      progressVersion: 2,
      estimatedRemainingSeconds: 18,
      requestedAt: '2026-12-02T13:00:00Z',
      storesDiscovered: 5,
      storesSynced: 3,
      productsUpserted: 20,
      observationsCreated: 60,
      errors: [],
    };
    const completedJob = {
      ...progressJob,
      status: 'Completed',
      stage: 'Completed',
      progressPercent: 100,
      progressVersion: 3,
      estimatedRemainingSeconds: 0,
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          makeStream([
            `: keepalive\n\nid: 2\nevent: progress\ndata: ${JSON.stringify(progressJob)}\n\n`,
            `id: 2\nevent: reconnect\ndata: {"lastVersion":2}\n\n`,
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          makeStream([
            `id: 3\nevent: completed\ndata: ${JSON.stringify(completedJob)}\n\n`,
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    try {
      const received: unknown[] = [];
      await new Promise<void>((resolve, reject) => {
        service.streamCarrefourSyncJob('job_sse').subscribe({
          next: (val) => received.push(val),
          error: reject,
          complete: resolve,
        });
      });

      expect(received).toEqual([progressJob, completedJob]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[0][0]).toBe(
        'http://localhost:5000/api/v1/stores/sync/carrefour/job_sse/stream',
      );
      expect(fetchMock.mock.calls[0][1].headers['Authorization']).toBe('Bearer mock_google_id_token');
      expect(fetchMock.mock.calls[1][0]).toBe(
        'http://localhost:5000/api/v1/stores/sync/carrefour/job_sse/stream',
      );
      expect(fetchMock.mock.calls[1][1].headers['Last-Event-ID']).toBe('2');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
