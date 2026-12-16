import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpResponse } from '@angular/common/http';
import { Observable, catchError, of, firstValueFrom, throwError, map } from 'rxjs';
import { SettingsService } from '../settings/settings.service';
import { GpsCoordinates, ProductOffer } from '../text-detection/types';
import { IndexedDbService } from '../storage/indexed-db.service';
import { AuthService } from '../auth/auth.service';

export enum PriceRating {
  NewSubmission = 0,
  BelowAverage = 1,
  Average = 2,
  AboveAverage = 3,
}

export interface PriceComparisonResponse {
  productName: string;
  currentPrice: number;
  averagePrice: number;
  minPrice: number;
  maxPrice: number;
  sampleCount: number;
  rating: PriceRating;
  radiusKm: number;
  timeWindowDays: number;
  tolerancePercent: number;
}

export interface PriceSubmissionResponse {
  success: boolean;
  message: string;
  submissionId: string;
}

export interface QueuedSubmission {
  id: string;
  url: string;
  payload: Record<string, unknown>;
  queuedAt: string;
}

export interface TargetItemDto {
  name: string;
  aliases: string[];
  categories: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface CreateTargetItemPayload {
  name: string;
  aliases?: string[];
  categories?: string[];
}

export interface UpdateTargetItemPayload {
  newName?: string;
  aliases?: string[];
  categories?: string[];
}

export interface PagedSyncedProductsResponse {
  items: SyncedProduct[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
}

export interface TargetItemCandidateDto {
  name: string;
  aliases: string[];
  categories: string[];
  sourceCount: number;
  sampleProducts: string[];
  alreadyInDictionary: boolean;
}

export interface ImportTargetItemsResponse {
  createdCount: number;
  updatedCount: number;
  items: TargetItemDto[];
}

export interface VtexCategoryDto {
  slug: string;
  name: string;
  enabled: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface CreateVtexCategoryPayload {
  slug: string;
  name?: string;
  enabled?: boolean;
}

export interface UpdateVtexCategoryPayload {
  newSlug?: string;
  name?: string;
  enabled?: boolean;
}

export interface HeaderDictionaryEntryDto {
  category: string;
  aliases: string[];
  updatedAt?: string;
}

export interface QuantityDictionaryEntryDto {
  quantity: number;
  unit: string;
  aliases: string[];
  updatedAt?: string;
}

export interface CarrefourSyncOptionsPayload {
  province?: string;
  targetItems?: string[];
  maxResultsPerItem?: number;
  targetCategories?: string[];
}

export interface CarrefourSyncConfig {
  province: string;
  targetItems: string[];
  maxResultsPerItem: number;
  targetCategories: string[];
}

export interface SyncedProduct {
  id: string;
  productName: string;
  category: string;
  basePrice: number;
  unit?: string | null;
  createdAt: string;
}

export interface UpdateSyncedProductPayload {
  productName: string;
  category: string;
  basePrice: number;
  unit?: string | null;
}

export interface DeleteSyncedProductResponse {
  productName: string;
  deletedObservations: number;
}

export interface DeleteAllSyncedProductsResponse {
  deletedProducts: number;
  deletedObservations: number;
}

export interface CarrefourSyncResult {
  storesDiscovered: number;
  storesSynced: number;
  productsUpserted: number;
  observationsCreated: number;
  errors: string[];
  duration: string;
}

export interface CarrefourSyncAcceptedResponse {
  jobId: string;
  status: string;
  functionName: string;
  message: string;
}

export type CarrefourSyncStage =
  | 'Queued'
  | 'DiscoveringStores'
  | 'SavingStores'
  | 'SyncingCategories'
  | 'Completed'
  | 'Failed';

export interface CarrefourSyncJob {
  jobId: string;
  status: 'Queued' | 'Running' | 'Completed' | 'Failed';
  stage?: CarrefourSyncStage | string;
  currentCategory?: string | null;
  completedCategories?: number;
  totalCategories?: number;
  progressPercent?: number;
  progressVersion?: number;
  estimatedRemainingSeconds?: number | null;
  requestedAt: string;
  startedAt?: string | null;
  completedAt?: string | null;
  storesDiscovered: number;
  storesSynced: number;
  productsUpserted: number;
  observationsCreated: number;
  errors: string[];
  duration?: string | null;
  errorMessage?: string | null;
}

export type CarrefourSyncResponse =
  | { mode: 'completed'; result: CarrefourSyncResult }
  | { mode: 'queued'; jobId: string; status: string; message: string };

@Injectable({
  providedIn: 'root',
})
export class PriceApiService {
  private readonly http = inject(HttpClient);
  private readonly settings = inject(SettingsService);
  private readonly idb = inject(IndexedDbService);
  private readonly auth = inject(AuthService);

  constructor() {
    this.registerOnlineListener();
  }

  /**
   * Price comparison lookup. Available to all users, including guest/unauthenticated sessions.
   */
  comparePrice(productName: string, price: number, coords?: GpsCoordinates): Observable<PriceComparisonResponse | null> {
    if (!productName || !price || !coords) {
      return of(null);
    }

    const url = `${this.settings.backendApiUrl()}/compare`;
    const payload = {
      productName,
      price,
      latitude: coords.latitude,
      longitude: coords.longitude,
      timeWindowDays: this.settings.timeWindowDays(),
      radiusKm: this.settings.radiusKm(),
      tolerancePercent: this.settings.tolerancePercent(),
    };

    return this.http.post<PriceComparisonResponse>(url, payload).pipe(
      catchError(() => of(null))
    );
  }

  /**
   * Submit observed product price. Restricted to authenticated users signed in with Google.
   * Guests/unauthenticated users cannot submit new data.
   */
  submitPrice(offer: ProductOffer, coords?: GpsCoordinates): Observable<PriceSubmissionResponse | null> {
    if (!this.auth.isAuthenticated()) {
      return of(null);
    }

    if (!offer.product || !offer.price || !coords) {
      return of(null);
    }

    const parsedPrice = Number.parseFloat(offer.price.replace(/[^0-9.]/g, ''));
    if (Number.isNaN(parsedPrice) || parsedPrice <= 0) {
      return of(null);
    }

    const url = `${this.settings.backendApiUrl()}/submit`;
    const user = this.auth.currentUser();
    const payload = {
      productName: offer.product,
      quantityOrUnit: offer.quantity ? `${offer.quantity.quantity} ${offer.quantity.unit}` : undefined,
      price: parsedPrice,
      currency: 'ARS',
      latitude: coords.latitude,
      longitude: coords.longitude,
      deviceId: user ? `usr_${user.id}` : this.getOrCreateDeviceId(),
    };

    return this.http.post<PriceSubmissionResponse>(url, payload).pipe(
      catchError(async (err: unknown) => {
        if (err instanceof HttpErrorResponse && (err.status === 401 || err.status === 403)) {
          return null;
        }
        await this.enqueueOfflineSubmission(url, payload);
        return {
          success: true,
          message: 'Saved offline. Submission queued for background sync.',
          submissionId: 'offline_queued',
        };
      })
    );
  }

  /**
   * Load persisted Carrefour sync configuration (province, target items, categories). Restricted to admins.
   */
  getCarrefourSyncConfig(): Observable<CarrefourSyncConfig> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }

    const url = this.resolveBackendEndpoint('/api/v1/stores/sync/carrefour/config');
    return this.http.get<CarrefourSyncConfig>(url);
  }

  /**
   * Save persisted Carrefour sync configuration (province, target items, categories). Restricted to admins.
   */
  saveCarrefourSyncConfig(config: CarrefourSyncOptionsPayload): Observable<CarrefourSyncConfig> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }

    const url = this.resolveBackendEndpoint('/api/v1/stores/sync/carrefour/config');
    return this.http.put<CarrefourSyncConfig>(url, config);
  }

  /**
   * List all synced catalog products. Restricted to admins.
   */
  getSyncedProducts(): Observable<SyncedProduct[]> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }

    const url = this.resolveBackendEndpoint('/api/v1/stores/products');
    return this.http.get<SyncedProduct[]>(url);
  }

  /**
   * List synced catalog products with standard server-side pagination and optional search filter.
   */
  getSyncedProductsPaged(
    page = 1,
    pageSize = 25,
    search = '',
  ): Observable<PagedSyncedProductsResponse> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }

    let url = this.resolveBackendEndpoint(
      `/api/v1/stores/products/paged?page=${encodeURIComponent(String(page))}&pageSize=${encodeURIComponent(String(pageSize))}`,
    );
    const trimmed = search.trim();
    if (trimmed) {
      url += `&search=${encodeURIComponent(trimmed)}`;
    }
    return this.http.get<PagedSyncedProductsResponse>(url);
  }

  /**
   * Update a synced catalog product's category, base price, or unit. Restricted to admins.
   */
  updateSyncedProduct(payload: UpdateSyncedProductPayload): Observable<SyncedProduct> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }

    const url = this.resolveBackendEndpoint('/api/v1/stores/products');
    return this.http.put<SyncedProduct>(url, payload);
  }

  /**
   * Delete a synced catalog product and cascade-delete its price observations. Restricted to admins.
   */
  deleteSyncedProduct(productName: string): Observable<DeleteSyncedProductResponse> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }

    const url = this.resolveBackendEndpoint(
      `/api/v1/stores/products?productName=${encodeURIComponent(productName)}`,
    );
    return this.http.delete<DeleteSyncedProductResponse>(url);
  }

  /**
   * Delete all synced catalog products and cascade-delete their price observations. Restricted to admins.
   */
  deleteAllSyncedProducts(): Observable<DeleteAllSyncedProductsResponse> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }

    const url = this.resolveBackendEndpoint('/api/v1/stores/products/all');
    return this.http.delete<DeleteAllSyncedProductsResponse>(url);
  }

  /**
   * Trigger Carrefour VTEX grocery sync. Restricted to authenticated admin users.
   * Returns `mode: 'queued'` (HTTP 202) in AWS async Lambda mode or `mode: 'completed'` (HTTP 200) locally.
   */
  syncCarrefour(options?: CarrefourSyncOptionsPayload): Observable<CarrefourSyncResponse> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }

    const url = this.resolveBackendEndpoint('/api/v1/stores/sync/carrefour');
    return this.http
      .post<CarrefourSyncResult | CarrefourSyncAcceptedResponse>(url, options ?? {}, {
        observe: 'response',
      })
      .pipe(
        map((res: HttpResponse<CarrefourSyncResult | CarrefourSyncAcceptedResponse>) => {
          if (res.status === 202 && res.body && 'jobId' in res.body) {
            return {
              mode: 'queued' as const,
              jobId: res.body.jobId,
              status: res.body.status,
              message: res.body.message,
            };
          }
          return {
            mode: 'completed' as const,
            result: res.body as CarrefourSyncResult,
          };
        }),
      );
  }

  /**
   * Poll status of an asynchronous Carrefour sync job. Restricted to authenticated admin users.
   */
  getCarrefourSyncJob(jobId: string): Observable<CarrefourSyncJob> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }

    const url = this.resolveBackendEndpoint(`/api/v1/stores/sync/carrefour/${encodeURIComponent(jobId)}`);
    return this.http.get<CarrefourSyncJob>(url);
  }

  /**
   * Stream real-time stage, progress, and ETA updates for a Carrefour sync job via Server-Sent Events.
   * Uses fetch() + ReadableStream so the Google OIDC Bearer token is sent in Authorization headers.
   * Automatically reconnects on server-initiated `reconnect` frames without re-sending unchanged state.
   */
  streamCarrefourSyncJob(jobId: string): Observable<CarrefourSyncJob> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }

    return new Observable<CarrefourSyncJob>((subscriber) => {
      const controller = new AbortController();
      let closed = false;

      const run = async (): Promise<void> => {
        let lastVersion: number | null = null;
        let reconnects = 0;
        let consecutiveErrors = 0;
        const maxReconnects = 12;
        const maxConsecutiveErrors = 3;

        while (!closed && !controller.signal.aborted) {
          const url = this.resolveBackendEndpoint(
            `/api/v1/stores/sync/carrefour/${encodeURIComponent(jobId)}/stream`,
          );
          const token = this.auth.getIdToken();
          const headers: Record<string, string> = {
            Accept: 'text/event-stream',
          };
          if (token) {
            headers['Authorization'] = `Bearer ${token}`;
          }
          if (lastVersion !== null) {
            headers['Last-Event-ID'] = String(lastVersion);
          }

          try {
            const response = await fetch(url, {
              method: 'GET',
              headers,
              signal: controller.signal,
            });

            if (!response.ok) {
              subscriber.error(
                new HttpErrorResponse({
                  status: response.status,
                  statusText: response.statusText,
                  url,
                }),
              );
              return;
            }

            if (!response.body) {
              throw new Error('SSE response stream is unavailable.');
            }

            consecutiveErrors = 0;
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let terminalReached = false;

            while (!closed) {
              const { value, done } = await reader.read();
              if (done) {
                break;
              }

              buffer += decoder.decode(value, { stream: true });
              const normalized = buffer.replace(/\r\n/g, '\n');
              const frames = normalized.split('\n\n');
              buffer = frames.pop() ?? '';

              for (const frame of frames) {
                const parsed = this.parseSseFrame(frame);
                if (!parsed) continue;

                if (parsed.id !== null) {
                  lastVersion = parsed.id;
                }

                if (parsed.event === 'reconnect') {
                  try {
                    const meta = JSON.parse(parsed.data) as { lastVersion?: number };
                    if (typeof meta.lastVersion === 'number' && meta.lastVersion >= 0) {
                      lastVersion = meta.lastVersion;
                    }
                  } catch {
                    // Keep existing cursor
                  }
                  continue;
                }

                if (parsed.event === 'error') {
                  let errMsg = 'Carrefour sync stream error.';
                  try {
                    const errBody = JSON.parse(parsed.data) as { message?: string };
                    if (errBody.message) errMsg = errBody.message;
                  } catch {
                    // Use default message
                  }
                  subscriber.error(new Error(errMsg));
                  return;
                }

                if (parsed.data) {
                  const job = JSON.parse(parsed.data) as CarrefourSyncJob;
                  if (typeof job.progressVersion === 'number') {
                    lastVersion = job.progressVersion;
                  }
                  subscriber.next(job);

                  if (
                    parsed.event === 'completed' ||
                    parsed.event === 'failed' ||
                    job.status === 'Completed' ||
                    job.status === 'Failed'
                  ) {
                    terminalReached = true;
                    subscriber.complete();
                    return;
                  }
                }
              }
            }

            if (terminalReached || closed) {
              return;
            }

            reconnects++;
            if (reconnects > maxReconnects) {
              subscriber.error(new Error('Sync stream exceeded maximum reconnect window.'));
              return;
            }
          } catch (err: unknown) {
            if (closed || controller.signal.aborted) {
              return;
            }

            if (err instanceof HttpErrorResponse) {
              subscriber.error(err);
              return;
            }

            consecutiveErrors++;
            if (consecutiveErrors > maxConsecutiveErrors) {
              subscriber.error(err instanceof Error ? err : new Error('Sync stream connection lost.'));
              return;
            }

            await this.delayWithAbort(1000 * consecutiveErrors, controller.signal);
          }
        }
      };

      void run().catch((err: unknown) => {
        if (!closed && !controller.signal.aborted) {
          subscriber.error(err);
        }
      });

      return () => {
        closed = true;
        controller.abort();
      };
    });
  }

  private parseSseFrame(rawFrame: string): { event: string; id: number | null; data: string } | null {
    const trimmed = rawFrame.trim();
    if (!trimmed) return null;

    let event = 'message';
    let id: number | null = null;
    const dataLines: string[] = [];

    for (const line of rawFrame.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const colonIdx = line.indexOf(':');
      const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
      const value = colonIdx === -1 ? '' : line.slice(colonIdx + 1).replace(/^ /, '');

      if (field === 'event') {
        event = value;
      } else if (field === 'id') {
        const parsedId = Number.parseInt(value, 10);
        if (!Number.isNaN(parsedId)) {
          id = parsedId;
        }
      } else if (field === 'data') {
        dataLines.push(value);
      }
    }

    if (dataLines.length === 0 && event === 'message') {
      return null;
    }

    return { event, id, data: dataLines.join('\n') };
  }

  private delayWithAbort(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private resolveBackendEndpoint(path: string): string {
    const apiBase = this.settings.backendApiUrl();
    const base =
      typeof window !== 'undefined' && window.location?.origin
        ? new URL(apiBase, window.location.origin)
        : new URL(apiBase);
    return new URL(path, base).toString();
  }

  private async enqueueOfflineSubmission(url: string, payload: Record<string, unknown>): Promise<void> {
    try {
      const item: QueuedSubmission = {
        id: `queued_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        url,
        payload,
        queuedAt: new Date().toISOString(),
      };
      await this.idb.put('offline_queue', item);
    } catch (e) {
      console.warn('Failed to queue offline submission:', e);
    }
  }

  async flushOfflineQueue(): Promise<void> {
    try {
      const queued = await this.idb.getAll<QueuedSubmission>('offline_queue');
      if (!queued || queued.length === 0) return;

      for (const item of queued) {
        try {
          await firstValueFrom(this.http.post(item.url, item.payload));
          await this.idb.delete('offline_queue', item.id);
        } catch {
          // Keep item in queue if still failing
        }
      }
    } catch (e) {
      console.warn('Error flushing offline queue:', e);
    }
  }

  private registerOnlineListener(): void {
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('online', () => {
        this.flushOfflineQueue();
      });
    }
  }

  private getOrCreateDeviceId(): string {
    let id = localStorage.getItem('lensclone_device_id');
    if (!id) {
      id = `dev_${Math.random().toString(36).substring(2, 11)}_${Date.now()}`;
      localStorage.setItem('lensclone_device_id', id);
    }
    return id;
  }

  // --- Target Items & OCR Dictionaries CRUD ---

  getTargetItems(): Observable<TargetItemDto[]> {
    return this.http.get<TargetItemDto[]>(this.resolveBackendEndpoint('/api/v1/target-items'));
  }

  getTargetItemCandidates(): Observable<TargetItemCandidateDto[]> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }
    return this.http.get<TargetItemCandidateDto[]>(
      this.resolveBackendEndpoint('/api/v1/target-items/candidates'),
    );
  }

  importTargetItems(items: CreateTargetItemPayload[]): Observable<ImportTargetItemsResponse> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }
    return this.http.post<ImportTargetItemsResponse>(
      this.resolveBackendEndpoint('/api/v1/target-items/import'),
      { items },
    );
  }

  createTargetItem(payload: CreateTargetItemPayload): Observable<TargetItemDto> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }
    return this.http.post<TargetItemDto>(this.resolveBackendEndpoint('/api/v1/target-items'), payload);
  }

  updateTargetItem(name: string, payload: UpdateTargetItemPayload): Observable<TargetItemDto> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }
    return this.http.put<TargetItemDto>(
      this.resolveBackendEndpoint(`/api/v1/target-items/${encodeURIComponent(name)}`),
      payload,
    );
  }

  deleteTargetItem(name: string): Observable<void> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }
    return this.http.delete<void>(
      this.resolveBackendEndpoint(`/api/v1/target-items/${encodeURIComponent(name)}`),
    );
  }

  getHeaderDictionary(): Observable<HeaderDictionaryEntryDto[]> {
    return this.http.get<HeaderDictionaryEntryDto[]>(
      this.resolveBackendEndpoint('/api/v1/dictionaries/headers'),
    );
  }

  upsertHeaderDictionary(category: string, aliases: string[]): Observable<HeaderDictionaryEntryDto> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }
    return this.http.put<HeaderDictionaryEntryDto>(
      this.resolveBackendEndpoint(`/api/v1/dictionaries/headers/${encodeURIComponent(category)}`),
      { aliases },
    );
  }

  deleteHeaderDictionary(category: string): Observable<void> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }
    return this.http.delete<void>(
      this.resolveBackendEndpoint(`/api/v1/dictionaries/headers/${encodeURIComponent(category)}`),
    );
  }

  getQuantityDictionary(): Observable<QuantityDictionaryEntryDto[]> {
    return this.http.get<QuantityDictionaryEntryDto[]>(
      this.resolveBackendEndpoint('/api/v1/dictionaries/quantities'),
    );
  }

  upsertQuantityDictionary(
    quantity: number,
    unit: string,
    aliases: string[],
  ): Observable<QuantityDictionaryEntryDto> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }
    return this.http.put<QuantityDictionaryEntryDto>(
      this.resolveBackendEndpoint(`/api/v1/dictionaries/quantities/${encodeURIComponent(String(quantity))}`),
      { unit, aliases },
    );
  }

  deleteQuantityDictionary(quantity: number): Observable<void> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }
    return this.http.delete<void>(
      this.resolveBackendEndpoint(`/api/v1/dictionaries/quantities/${encodeURIComponent(String(quantity))}`),
    );
  }

  getVtexCategories(): Observable<VtexCategoryDto[]> {
    return this.http.get<VtexCategoryDto[]>(
      this.resolveBackendEndpoint('/api/v1/vtex-categories'),
    );
  }

  createVtexCategory(payload: CreateVtexCategoryPayload): Observable<VtexCategoryDto> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }
    return this.http.post<VtexCategoryDto>(
      this.resolveBackendEndpoint('/api/v1/vtex-categories'),
      payload,
    );
  }

  updateVtexCategory(slug: string, payload: UpdateVtexCategoryPayload): Observable<VtexCategoryDto> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }
    return this.http.put<VtexCategoryDto>(
      this.resolveBackendEndpoint(`/api/v1/vtex-categories/${encodeURIComponent(slug)}`),
      payload,
    );
  }

  setAllVtexCategoriesEnabled(enabled: boolean): Observable<VtexCategoryDto[]> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }
    return this.http.put<VtexCategoryDto[]>(
      this.resolveBackendEndpoint('/api/v1/vtex-categories/bulk-enabled'),
      { enabled },
    );
  }

  deleteVtexCategory(slug: string): Observable<void> {
    if (!this.auth.isAdmin()) {
      return throwError(() => new Error('Admin access required.'));
    }
    return this.http.delete<void>(
      this.resolveBackendEndpoint(`/api/v1/vtex-categories/${encodeURIComponent(slug)}`),
    );
  }
}
