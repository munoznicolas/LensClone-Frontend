import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom, Subscription } from 'rxjs';
import { AuthService } from '../../../services/auth/auth.service';
import {
  ARGENTINA_PROVINCES,
  DEFAULT_ARGENTINA_PROVINCE,
} from '../../../services/backend/argentina-provinces';
import {
  CarrefourSyncJob,
  CarrefourSyncOptionsPayload,
  CarrefourSyncResult,
  PriceApiService,
  SyncedProduct,
} from '../../../services/backend/price-api.service';
import {
  DEFAULT_GROCERY_WORDS,
  DictionaryMatcherService,
} from '../../../services/text-detection/dictionary/dictionary-matcher.service';
import { I18nService } from '../../../services/i18n/i18n.service';

@Component({
  selector: 'app-carrefour-sync',
  standalone: true,
  imports: [DecimalPipe],
  templateUrl: './carrefour-sync.component.html',
  styleUrl: './carrefour-sync.component.css',
})
export class CarrefourSyncComponent implements OnInit, OnDestroy {
  readonly authService = inject(AuthService);
  readonly i18n = inject(I18nService);

  readonly argentinaProvinces = ARGENTINA_PROVINCES;
  readonly syncProvince = signal<string>(DEFAULT_ARGENTINA_PROVINCE);
  readonly syncMaxResultsPerItem = signal<number>(5);
  readonly syncTargetItems = signal<string[]>([...DEFAULT_GROCERY_WORDS]);
  readonly newSyncItemInput = signal<string>('');
  readonly syncMeat = signal<boolean>(true);
  readonly syncProduce = signal<boolean>(true);
  readonly carrefourSyncing = signal<boolean>(false);
  readonly carrefourSyncJob = signal<CarrefourSyncJob | null>(null);
  readonly carrefourSyncResult = signal<CarrefourSyncResult | null>(null);
  readonly carrefourSyncError = signal<string | null>(null);

  // Synced products catalog management signals
  readonly syncedProducts = signal<SyncedProduct[]>([]);
  readonly productsSearch = signal<string>('');
  readonly productsLoading = signal<boolean>(false);
  readonly productsError = signal<string | null>(null);
  readonly productsNotice = signal<string | null>(null);
  readonly editingProductName = signal<string | null>(null);
  readonly editCategory = signal<string>('');
  readonly editBasePrice = signal<string>('');
  readonly editUnit = signal<string>('');
  readonly savingProduct = signal<boolean>(false);
  readonly deletingProductName = signal<string | null>(null);

  readonly filteredSyncedProducts = computed(() => {
    const query = this.productsSearch().trim().toLowerCase();
    const list = this.syncedProducts();
    if (!query) return list;
    return list.filter(
      (p) =>
        p.productName.toLowerCase().includes(query) ||
        p.category.toLowerCase().includes(query) ||
        (p.unit ?? '').toLowerCase().includes(query),
    );
  });

  private readonly priceApi = inject(PriceApiService, { optional: true });
  private readonly dictionaryMatcher = inject(DictionaryMatcherService, { optional: true });
  private syncStreamSub?: Subscription;

  async ngOnInit(): Promise<void> {
    if (!this.authService.isAdmin()) {
      return;
    }
    await Promise.all([this.loadCarrefourSyncConfig(), this.loadSyncedProducts()]);
  }

  ngOnDestroy(): void {
    this.stopSyncStream();
  }

  updateNumericSignal(target: ReturnType<typeof signal<number>>, event: Event): void {
    const val = Number((event.target as HTMLInputElement).value);
    if (!Number.isNaN(val)) {
      target.set(val);
    }
  }

  onProvinceChange(event: Event): void {
    const province = (event.target as HTMLSelectElement).value;
    if (province) {
      this.syncProvince.set(province);
      this.persistCarrefourSyncConfig();
    }
  }

  onNewSyncItemInput(event: Event): void {
    this.newSyncItemInput.set((event.target as HTMLInputElement).value);
  }

  addSyncTargetItem(): void {
    const raw = this.newSyncItemInput().trim().toUpperCase();
    if (!raw) return;

    const current = this.syncTargetItems();
    if (!current.includes(raw)) {
      const updated = [...current, raw];
      this.syncTargetItems.set(updated);
      this.dictionaryMatcher?.setAdditionalProducts(updated);
      this.persistCarrefourSyncConfig();
    }
    this.newSyncItemInput.set('');
  }

  removeSyncTargetItem(item: string): void {
    const updated = this.syncTargetItems().filter((entry) => entry !== item);
    this.syncTargetItems.set(updated);
    this.dictionaryMatcher?.setAdditionalProducts(updated);
    if (updated.length > 0) {
      this.persistCarrefourSyncConfig();
    }
  }

  resetSyncTargetItems(): void {
    const defaults = [...DEFAULT_GROCERY_WORDS];
    this.syncTargetItems.set(defaults);
    this.dictionaryMatcher?.setAdditionalProducts(defaults);
    this.persistCarrefourSyncConfig();
  }

  hasTargetSyncItems(): boolean {
    return this.syncTargetItems().length > 0;
  }

  private buildCarrefourSyncOptions(): CarrefourSyncOptionsPayload {
    const targetCategories: string[] = [];
    if (this.syncMeat()) targetCategories.push('carnes-y-pescados');
    if (this.syncProduce()) targetCategories.push('frutas-y-verduras');

    return {
      province: this.syncProvince(),
      targetItems: [...this.syncTargetItems()],
      maxResultsPerItem: Math.max(1, Math.min(50, Math.round(this.syncMaxResultsPerItem()))),
      targetCategories,
    };
  }

  private async loadCarrefourSyncConfig(): Promise<void> {
    if (!this.priceApi || typeof this.priceApi.getCarrefourSyncConfig !== 'function') {
      return;
    }

    try {
      const config = await firstValueFrom(this.priceApi.getCarrefourSyncConfig());
      if (config.province) {
        this.syncProvince.set(config.province);
      }
      if (Array.isArray(config.targetItems) && config.targetItems.length > 0) {
        const normalized = config.targetItems
          .map((item) => item.trim().toUpperCase())
          .filter((item) => item.length > 0);
        if (normalized.length > 0) {
          this.syncTargetItems.set(normalized);
          this.dictionaryMatcher?.setAdditionalProducts(normalized);
        }
      }
      if (typeof config.maxResultsPerItem === 'number' && config.maxResultsPerItem >= 1) {
        this.syncMaxResultsPerItem.set(config.maxResultsPerItem);
      }
      if (Array.isArray(config.targetCategories)) {
        this.syncMeat.set(config.targetCategories.includes('carnes-y-pescados'));
        this.syncProduce.set(config.targetCategories.includes('frutas-y-verduras'));
      }
    } catch {
      // Keep local dictionary defaults if backend config cannot be fetched
    }
  }

  private persistCarrefourSyncConfig(): void {
    if (
      !this.authService.isAdmin() ||
      !this.priceApi ||
      typeof this.priceApi.saveCarrefourSyncConfig !== 'function' ||
      !this.hasTargetSyncItems()
    ) {
      return;
    }

    const options = this.buildCarrefourSyncOptions();
    void firstValueFrom(this.priceApi.saveCarrefourSyncConfig(options)).catch(() => {
      // Non-blocking persistence; sync still sends the current list explicitly
    });
  }

  async triggerCarrefourSync(): Promise<void> {
    if (
      !this.authService.isAdmin() ||
      !this.priceApi ||
      this.carrefourSyncing() ||
      !this.hasTargetSyncItems()
    ) {
      return;
    }

    const options = this.buildCarrefourSyncOptions();
    this.persistCarrefourSyncConfig();

    this.stopSyncStream();
    this.carrefourSyncing.set(true);
    this.carrefourSyncJob.set(null);
    this.carrefourSyncResult.set(null);
    this.carrefourSyncError.set(null);

    try {
      const response = await firstValueFrom(this.priceApi.syncCarrefour(options));
      if (response.mode === 'completed') {
        this.carrefourSyncResult.set(response.result);
        this.carrefourSyncing.set(false);
        void this.loadSyncedProducts();
        return;
      }

      this.carrefourSyncJob.set({
        jobId: response.jobId,
        status: 'Queued',
        stage: 'Queued',
        progressPercent: 0,
        progressVersion: 0,
        totalCategories: options.targetItems?.length ?? 0,
        completedCategories: 0,
        estimatedRemainingSeconds: null,
        requestedAt: new Date().toISOString(),
        storesDiscovered: 0,
        storesSynced: 0,
        productsUpserted: 0,
        observationsCreated: 0,
        errors: [],
      });
      this.startSyncStream(response.jobId);
    } catch (err: unknown) {
      const message =
        err instanceof HttpErrorResponse
          ? this.i18n.t('debug.carrefourSync.errorHttp', {
              status: err.status || 'network',
            })
          : err instanceof Error
            ? err.message
            : this.i18n.t('debug.carrefourSync.errorGeneric');
      this.carrefourSyncError.set(message);
      this.carrefourSyncing.set(false);
    }
  }

  getSyncStageLabel(job: CarrefourSyncJob): string {
    switch (job.stage) {
      case 'DiscoveringStores':
        return this.i18n.t('debug.carrefourSync.stageDiscoveringStores');
      case 'SavingStores':
        return this.i18n.t('debug.carrefourSync.stageSavingStores', {
          synced: job.storesSynced,
          discovered: job.storesDiscovered,
        });
      case 'SyncingCategories':
        return this.i18n.t('debug.carrefourSync.stageSyncingCategories', {
          category: this.formatCategoryLabel(job.currentCategory),
          completed: job.completedCategories ?? 0,
          total: job.totalCategories ?? 0,
        });
      case 'Queued':
      default:
        return job.status === 'Running'
          ? this.i18n.t('debug.carrefourSync.statusRunning')
          : this.i18n.t('debug.carrefourSync.stageQueued');
    }
  }

  formatSyncEta(seconds?: number | null): string {
    if (seconds === null || seconds === undefined || seconds < 0) {
      return this.i18n.t('debug.carrefourSync.etaEstimating');
    }
    if (seconds < 60) {
      return this.i18n.t('debug.carrefourSync.etaSeconds', { seconds });
    }
    const minutes = Math.floor(seconds / 60);
    const remSeconds = seconds % 60;
    return this.i18n.t('debug.carrefourSync.etaMinutesSeconds', {
      minutes,
      seconds: remSeconds,
    });
  }

  private formatCategoryLabel(slug?: string | null): string {
    if (slug === 'carnes-y-pescados') {
      return this.i18n.t('debug.carrefourSync.catMeat');
    }
    if (slug === 'frutas-y-verduras') {
      return this.i18n.t('debug.carrefourSync.catProduce');
    }
    return slug ?? '';
  }

  private startSyncStream(jobId: string): void {
    if (!this.priceApi) {
      this.carrefourSyncing.set(false);
      return;
    }

    this.syncStreamSub = this.priceApi.streamCarrefourSyncJob(jobId).subscribe({
      next: (job) => {
        if (job.status === 'Completed') {
          this.carrefourSyncResult.set({
            storesDiscovered: job.storesDiscovered,
            storesSynced: job.storesSynced,
            productsUpserted: job.productsUpserted,
            observationsCreated: job.observationsCreated,
            errors: job.errors ?? [],
            duration: job.duration ?? '',
          });
          this.carrefourSyncJob.set(null);
          this.stopSyncStream();
          this.carrefourSyncing.set(false);
          void this.loadSyncedProducts();
          return;
        }

        if (job.status === 'Failed') {
          this.carrefourSyncError.set(
            job.errorMessage || this.i18n.t('debug.carrefourSync.errorGeneric'),
          );
          this.carrefourSyncJob.set(null);
          this.stopSyncStream();
          this.carrefourSyncing.set(false);
          return;
        }

        this.carrefourSyncJob.set(job);
      },
      error: (err: unknown) => {
        const message =
          err instanceof HttpErrorResponse
            ? this.i18n.t('debug.carrefourSync.errorHttp', {
                status: err.status || 'network',
              })
            : err instanceof Error
              ? err.message
              : this.i18n.t('debug.carrefourSync.errorGeneric');
        this.carrefourSyncError.set(message);
        this.carrefourSyncJob.set(null);
        this.stopSyncStream();
        this.carrefourSyncing.set(false);
      },
    });
  }

  private stopSyncStream(): void {
    if (this.syncStreamSub) {
      this.syncStreamSub.unsubscribe();
      this.syncStreamSub = undefined;
    }
  }

  // --- Synced Products Management ---

  async loadSyncedProducts(): Promise<void> {
    if (
      !this.authService.isAdmin() ||
      !this.priceApi ||
      typeof this.priceApi.getSyncedProducts !== 'function'
    ) {
      return;
    }

    this.productsLoading.set(true);
    this.productsError.set(null);
    try {
      const items = await firstValueFrom(this.priceApi.getSyncedProducts());
      this.syncedProducts.set(items);
    } catch {
      this.productsError.set(this.i18n.t('dataSync.products.loadError'));
    } finally {
      this.productsLoading.set(false);
    }
  }

  onProductsSearchInput(event: Event): void {
    this.productsSearch.set((event.target as HTMLInputElement).value);
  }

  startEditProduct(product: SyncedProduct): void {
    this.productsError.set(null);
    this.productsNotice.set(null);
    this.editingProductName.set(product.productName);
    this.editCategory.set(product.category);
    this.editBasePrice.set(String(product.basePrice));
    this.editUnit.set(product.unit ?? '');
  }

  cancelEditProduct(): void {
    this.editingProductName.set(null);
  }

  onEditField(target: ReturnType<typeof signal<string>>, event: Event): void {
    target.set((event.target as HTMLInputElement).value);
  }

  async saveEditProduct(product: SyncedProduct): Promise<void> {
    if (!this.priceApi || this.savingProduct()) return;

    const category = this.editCategory().trim();
    const basePrice = Number(this.editBasePrice());
    const unit = this.editUnit().trim() || null;

    if (!category || Number.isNaN(basePrice) || basePrice <= 0) {
      this.productsError.set(this.i18n.t('dataSync.products.saveError'));
      return;
    }

    this.savingProduct.set(true);
    this.productsError.set(null);
    try {
      const updated = await firstValueFrom(
        this.priceApi.updateSyncedProduct({
          productName: product.productName,
          category,
          basePrice,
          unit,
        }),
      );
      this.syncedProducts.update((list) =>
        list.map((item) => (item.productName === updated.productName ? updated : item)),
      );
      this.editingProductName.set(null);
    } catch {
      this.productsError.set(this.i18n.t('dataSync.products.saveError'));
    } finally {
      this.savingProduct.set(false);
    }
  }

  async deleteProduct(product: SyncedProduct): Promise<void> {
    if (!this.priceApi || this.deletingProductName()) return;

    this.deletingProductName.set(product.productName);
    this.productsError.set(null);
    this.productsNotice.set(null);
    try {
      const res = await firstValueFrom(this.priceApi.deleteSyncedProduct(product.productName));
      this.syncedProducts.update((list) =>
        list.filter((item) => item.productName !== product.productName),
      );
      if (this.editingProductName() === product.productName) {
        this.editingProductName.set(null);
      }
      this.productsNotice.set(
        this.i18n.t('dataSync.products.deletedNotice', {
          product: res.productName,
          count: res.deletedObservations,
        }),
      );
    } catch {
      this.productsError.set(this.i18n.t('dataSync.products.deleteError'));
    } finally {
      this.deletingProductName.set(null);
    }
  }
}
