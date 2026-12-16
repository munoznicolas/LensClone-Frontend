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
  HeaderDictionaryEntryDto,
  PriceApiService,
  QuantityDictionaryEntryDto,
  SyncedProduct,
  TargetItemDto,
  VtexCategoryDto,
} from '../../../services/backend/price-api.service';
import { DictionaryMatcherService } from '../../../services/text-detection/dictionary/dictionary-matcher.service';
import { DictionarySyncService } from '../../../services/text-detection/dictionary/dictionary-sync.service';
import { I18nService } from '../../../services/i18n/i18n.service';
import { AdminTableComponent } from '../shared/admin-table/admin-table.component';

export interface EditableTargetCandidate {
  name: string;
  aliasesText: string;
  categories: string[];
  sourceCount: number;
  sampleProducts: string[];
  alreadyInDictionary: boolean;
  selected: boolean;
}

@Component({
  selector: 'app-carrefour-sync',
  standalone: true,
  imports: [DecimalPipe, AdminTableComponent],
  templateUrl: './carrefour-sync.component.html',
  styleUrl: './carrefour-sync.component.css',
})
export class CarrefourSyncComponent implements OnInit, OnDestroy {
  readonly authService = inject(AuthService);
  readonly i18n = inject(I18nService);

  readonly argentinaProvinces = ARGENTINA_PROVINCES;
  readonly syncProvince = signal<string>(DEFAULT_ARGENTINA_PROVINCE);
  readonly syncMaxResultsPerItem = signal<number>(5);
  readonly targetItems = signal<TargetItemDto[]>([]);
  readonly syncTargetItems = computed(() => this.targetItems().map((t) => t.name));
  readonly newSyncItemInput = signal<string>('');
  readonly newSyncItemAliasesInput = signal<string>('');
  readonly newSyncItemCategoriesInput = signal<string>('');
  readonly editingTargetItemName = signal<string | null>(null);
  readonly editTargetItemAliases = signal<string>('');
  readonly editTargetItemCategories = signal<string>('');
  readonly targetItemsError = signal<string | null>(null);
  readonly targetItemsLoading = signal<boolean>(false);
  readonly candidatesOpen = signal<boolean>(false);
  readonly candidatesLoading = signal<boolean>(false);
  readonly candidatesImporting = signal<boolean>(false);
  readonly targetCandidates = signal<EditableTargetCandidate[]>([]);
  readonly selectedCandidatesCount = computed(
    () => this.targetCandidates().filter((c) => c.selected).length,
  );

  readonly headerEntries = signal<HeaderDictionaryEntryDto[]>([]);
  readonly newHeaderCategory = signal<string>('');
  readonly newHeaderAliases = signal<string>('');
  readonly quantityEntries = signal<QuantityDictionaryEntryDto[]>([]);
  readonly newQuantityValue = signal<string>('');
  readonly newQuantityUnit = signal<string>('kg');
  readonly newQuantityAliases = signal<string>('');
  readonly dictionaryAdminError = signal<string | null>(null);

  readonly vtexCategories = signal<VtexCategoryDto[]>([]);
  readonly vtexCategoriesLoading = signal<boolean>(false);
  readonly vtexCategoriesError = signal<string | null>(null);
  readonly manageVtexCategories = signal<boolean>(false);
  readonly enabledVtexCategoriesCount = computed(
    () => this.vtexCategories().filter((c) => c.enabled).length,
  );
  readonly allVtexCategoriesSelected = computed(
    () =>
      this.vtexCategories().length > 0 &&
      this.enabledVtexCategoriesCount() === this.vtexCategories().length,
  );
  readonly enabledVtexCategorySlugs = computed(() =>
    this.vtexCategories()
      .filter((c) => c.enabled)
      .map((c) => c.slug),
  );
  readonly newVtexCategorySlug = signal<string>('');
  readonly newVtexCategoryName = signal<string>('');
  readonly editingVtexCategorySlug = signal<string | null>(null);
  readonly editVtexCategorySlug = signal<string>('');
  readonly editVtexCategoryName = signal<string>('');

  readonly carrefourSyncing = signal<boolean>(false);
  readonly carrefourSyncJob = signal<CarrefourSyncJob | null>(null);
  readonly carrefourSyncResult = signal<CarrefourSyncResult | null>(null);
  readonly carrefourSyncError = signal<string | null>(null);

  // Synced products catalog management signals
  readonly syncedProducts = signal<SyncedProduct[]>([]);
  readonly productsSearch = signal<string>('');
  readonly productsPage = signal<number>(1);
  readonly productsPageSize = signal<number>(25);
  readonly productsTotalCount = signal<number>(0);
  readonly productsTotalPages = signal<number>(1);
  readonly productsPageSizes = [10, 25, 50, 100];
  readonly productsRangeStart = computed(() =>
    this.productsTotalCount() === 0
      ? 0
      : (this.productsPage() - 1) * this.productsPageSize() + 1,
  );
  readonly productsRangeEnd = computed(() =>
    Math.min(
      this.productsTotalCount(),
      (this.productsPage() - 1) * this.productsPageSize() + this.syncedProducts().length,
    ),
  );
  readonly productsLoading = signal<boolean>(false);
  readonly productsError = signal<string | null>(null);
  readonly productsNotice = signal<string | null>(null);
  readonly editingProductName = signal<string | null>(null);
  readonly editCategory = signal<string>('');
  readonly editBasePrice = signal<string>('');
  readonly editUnit = signal<string>('');
  readonly savingProduct = signal<boolean>(false);
  readonly deletingProductName = signal<string | null>(null);
  readonly deletingAllProducts = signal<boolean>(false);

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
  private readonly dictionarySync = inject(DictionarySyncService, { optional: true });
  private syncStreamSub?: Subscription;
  private productsSearchTimer?: ReturnType<typeof setTimeout>;

  async ngOnInit(): Promise<void> {
    if (!this.authService.isAdmin()) {
      return;
    }
    await Promise.all([
      this.loadCarrefourSyncConfig(),
      this.loadTargetItems(),
      this.loadVtexCategories(),
      this.loadOcrDictionaries(),
      this.loadSyncedProducts(),
    ]);
  }

  ngOnDestroy(): void {
    this.stopSyncStream();
    if (this.productsSearchTimer) {
      clearTimeout(this.productsSearchTimer);
      this.productsSearchTimer = undefined;
    }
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

  onTextSignalInput(target: ReturnType<typeof signal<string>>, event: Event): void {
    target.set((event.target as HTMLInputElement).value);
  }

  async loadTargetItems(): Promise<void> {
    if (!this.priceApi || typeof this.priceApi.getTargetItems !== 'function') {
      return;
    }
    this.targetItemsLoading.set(true);
    this.targetItemsError.set(null);
    try {
      const items = await firstValueFrom(this.priceApi.getTargetItems());
      this.targetItems.set(items);
      this.dictionaryMatcher?.setTargetItems(items);
    } catch (err) {
      this.targetItemsError.set(this.formatError(err));
    } finally {
      this.targetItemsLoading.set(false);
    }
  }

  async addSyncTargetItem(): Promise<void> {
    const raw = this.newSyncItemInput().trim().toUpperCase();
    if (!raw || !this.priceApi || typeof this.priceApi.createTargetItem !== 'function') return;

    this.targetItemsError.set(null);
    const aliases = this.parseCommaList(this.newSyncItemAliasesInput(), true);
    const categories = this.parseCommaList(this.newSyncItemCategoriesInput(), false);

    try {
      const created = await firstValueFrom(
        this.priceApi.createTargetItem({ name: raw, aliases, categories }),
      );
      const updated = [...this.targetItems(), created].sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      this.targetItems.set(updated);
      this.dictionaryMatcher?.setTargetItems(updated);
      this.newSyncItemInput.set('');
      this.newSyncItemAliasesInput.set('');
      this.newSyncItemCategoriesInput.set('');
    } catch (err) {
      this.targetItemsError.set(this.formatError(err));
    }
  }

  startEditTargetItem(item: TargetItemDto): void {
    this.editingTargetItemName.set(item.name);
    this.editTargetItemAliases.set((item.aliases ?? []).join(', '));
    this.editTargetItemCategories.set((item.categories ?? []).join(', '));
    this.targetItemsError.set(null);
  }

  cancelEditTargetItem(): void {
    this.editingTargetItemName.set(null);
  }

  async saveTargetItemEdit(name: string): Promise<void> {
    if (!this.priceApi || typeof this.priceApi.updateTargetItem !== 'function') return;
    this.targetItemsError.set(null);
    const aliases = this.parseCommaList(this.editTargetItemAliases(), true);
    const categories = this.parseCommaList(this.editTargetItemCategories(), false);

    try {
      const updatedItem = await firstValueFrom(
        this.priceApi.updateTargetItem(name, { aliases, categories }),
      );
      const updated = this.targetItems().map((t) => (t.name === name ? updatedItem : t));
      this.targetItems.set(updated);
      this.dictionaryMatcher?.setTargetItems(updated);
      this.editingTargetItemName.set(null);
    } catch (err) {
      this.targetItemsError.set(this.formatError(err));
    }
  }

  async removeSyncTargetItem(item: string): Promise<void> {
    if (!this.priceApi || typeof this.priceApi.deleteTargetItem !== 'function') return;
    this.targetItemsError.set(null);
    try {
      await firstValueFrom(this.priceApi.deleteTargetItem(item));
      const updated = this.targetItems().filter((entry) => entry.name !== item);
      this.targetItems.set(updated);
      this.dictionaryMatcher?.setTargetItems(updated);
      if (this.editingTargetItemName() === item) {
        this.editingTargetItemName.set(null);
      }
    } catch (err) {
      this.targetItemsError.set(this.formatError(err));
    }
  }

  async loadTargetItemCandidates(): Promise<void> {
    if (!this.priceApi || typeof this.priceApi.getTargetItemCandidates !== 'function') return;
    this.candidatesLoading.set(true);
    this.targetItemsError.set(null);
    try {
      const list = await firstValueFrom(this.priceApi.getTargetItemCandidates());
      this.targetCandidates.set(
        list.map((c) => ({
          name: c.name,
          aliasesText: (c.aliases ?? []).join(', '),
          categories: c.categories ?? [],
          sourceCount: c.sourceCount,
          sampleProducts: c.sampleProducts ?? [],
          alreadyInDictionary: c.alreadyInDictionary,
          selected: !c.alreadyInDictionary,
        })),
      );
      this.candidatesOpen.set(true);
    } catch (err) {
      this.targetItemsError.set(this.formatError(err));
    } finally {
      this.candidatesLoading.set(false);
    }
  }

  dismissTargetCandidates(): void {
    this.candidatesOpen.set(false);
    this.targetCandidates.set([]);
  }

  toggleCandidateSelected(index: number): void {
    this.targetCandidates.update((list) =>
      list.map((c, idx) => (idx === index ? { ...c, selected: !c.selected } : c)),
    );
  }

  updateCandidateField(index: number, field: 'name' | 'aliasesText', event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.targetCandidates.update((list) =>
      list.map((c, idx) => (idx === index ? { ...c, [field]: value } : c)),
    );
  }

  async importSelectedCandidates(): Promise<void> {
    if (!this.priceApi || typeof this.priceApi.importTargetItems !== 'function') return;
    const selected = this.targetCandidates()
      .filter((c) => c.selected && c.name.trim().length >= 2)
      .map((c) => ({
        name: c.name.trim().toUpperCase(),
        aliases: this.parseCommaList(c.aliasesText, true),
        categories: c.categories,
      }));
    if (selected.length === 0) return;

    this.candidatesImporting.set(true);
    this.targetItemsError.set(null);
    try {
      const res = await firstValueFrom(this.priceApi.importTargetItems(selected));
      const sorted = [...res.items].sort((a, b) => a.name.localeCompare(b.name));
      this.targetItems.set(sorted);
      this.dictionaryMatcher?.setTargetItems(sorted);
      this.dismissTargetCandidates();
    } catch (err) {
      this.targetItemsError.set(this.formatError(err));
    } finally {
      this.candidatesImporting.set(false);
    }
  }

  async loadOcrDictionaries(): Promise<void> {
    if (!this.priceApi) return;
    this.dictionaryAdminError.set(null);
    try {
      const [headers, quantities] = await Promise.all([
        typeof this.priceApi.getHeaderDictionary === 'function'
          ? firstValueFrom(this.priceApi.getHeaderDictionary())
          : Promise.resolve([]),
        typeof this.priceApi.getQuantityDictionary === 'function'
          ? firstValueFrom(this.priceApi.getQuantityDictionary())
          : Promise.resolve([]),
      ]);
      this.headerEntries.set(headers);
      this.quantityEntries.set(quantities);
      this.dictionaryMatcher?.setHeaderDictionary(headers);
      this.dictionaryMatcher?.setQuantityDictionary(quantities);
    } catch (err) {
      this.dictionaryAdminError.set(this.formatError(err));
    }
  }

  async saveHeaderEntry(): Promise<void> {
    const category = this.newHeaderCategory().trim().toUpperCase();
    const aliases = this.parseCommaList(this.newHeaderAliases(), true);
    if (!category || aliases.length === 0 || !this.priceApi?.upsertHeaderDictionary) return;

    this.dictionaryAdminError.set(null);
    try {
      const saved = await firstValueFrom(this.priceApi.upsertHeaderDictionary(category, aliases));
      const next = [...this.headerEntries().filter((h) => h.category !== saved.category), saved].sort(
        (a, b) => a.category.localeCompare(b.category),
      );
      this.headerEntries.set(next);
      this.dictionaryMatcher?.setHeaderDictionary(next);
      this.dictionarySync?.invalidateStaticCaches();
      this.newHeaderCategory.set('');
      this.newHeaderAliases.set('');
    } catch (err) {
      this.dictionaryAdminError.set(this.formatError(err));
    }
  }

  async deleteHeaderEntry(category: string): Promise<void> {
    if (!this.priceApi?.deleteHeaderDictionary) return;
    this.dictionaryAdminError.set(null);
    try {
      await firstValueFrom(this.priceApi.deleteHeaderDictionary(category));
      const next = this.headerEntries().filter((h) => h.category !== category);
      this.headerEntries.set(next);
      this.dictionaryMatcher?.setHeaderDictionary(next);
      this.dictionarySync?.invalidateStaticCaches();
    } catch (err) {
      this.dictionaryAdminError.set(this.formatError(err));
    }
  }

  async saveQuantityEntry(): Promise<void> {
    const qty = Number(this.newQuantityValue());
    const unit = this.newQuantityUnit().trim().toLowerCase() || 'kg';
    const aliases = this.parseCommaList(this.newQuantityAliases(), true);
    if (!Number.isFinite(qty) || qty <= 0 || aliases.length === 0 || !this.priceApi?.upsertQuantityDictionary) {
      return;
    }

    this.dictionaryAdminError.set(null);
    try {
      const saved = await firstValueFrom(
        this.priceApi.upsertQuantityDictionary(qty, unit, aliases),
      );
      const next = [...this.quantityEntries().filter((q) => q.quantity !== saved.quantity), saved].sort(
        (a, b) => b.quantity - a.quantity,
      );
      this.quantityEntries.set(next);
      this.dictionaryMatcher?.setQuantityDictionary(next);
      this.dictionarySync?.invalidateStaticCaches();
      this.newQuantityValue.set('');
      this.newQuantityAliases.set('');
    } catch (err) {
      this.dictionaryAdminError.set(this.formatError(err));
    }
  }

  async deleteQuantityEntry(quantity: number): Promise<void> {
    if (!this.priceApi?.deleteQuantityDictionary) return;
    this.dictionaryAdminError.set(null);
    try {
      await firstValueFrom(this.priceApi.deleteQuantityDictionary(quantity));
      const next = this.quantityEntries().filter((q) => q.quantity !== quantity);
      this.quantityEntries.set(next);
      this.dictionaryMatcher?.setQuantityDictionary(next);
      this.dictionarySync?.invalidateStaticCaches();
    } catch (err) {
      this.dictionaryAdminError.set(this.formatError(err));
    }
  }

  async loadVtexCategories(): Promise<void> {
    if (!this.priceApi || typeof this.priceApi.getVtexCategories !== 'function') {
      return;
    }
    this.vtexCategoriesLoading.set(true);
    this.vtexCategoriesError.set(null);
    try {
      const categories = await firstValueFrom(this.priceApi.getVtexCategories());
      this.vtexCategories.set(categories);
    } catch (err) {
      this.vtexCategoriesError.set(this.formatError(err));
    } finally {
      this.vtexCategoriesLoading.set(false);
    }
  }

  async addVtexCategory(): Promise<void> {
    const slug = this.newVtexCategorySlug().trim().toLowerCase();
    const name = this.newVtexCategoryName().trim();
    if (!slug || !this.priceApi || typeof this.priceApi.createVtexCategory !== 'function') {
      return;
    }

    this.vtexCategoriesError.set(null);
    try {
      const created = await firstValueFrom(
        this.priceApi.createVtexCategory({
          slug,
          name: name || undefined,
        }),
      );
      const next = [...this.vtexCategories(), created].sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      this.vtexCategories.set(next);
      this.newVtexCategorySlug.set('');
      this.newVtexCategoryName.set('');
    } catch (err) {
      this.vtexCategoriesError.set(this.formatError(err));
    }
  }

  startEditVtexCategory(category: VtexCategoryDto): void {
    this.editingVtexCategorySlug.set(category.slug);
    this.editVtexCategorySlug.set(category.slug);
    this.editVtexCategoryName.set(category.name);
    this.vtexCategoriesError.set(null);
  }

  cancelEditVtexCategory(): void {
    this.editingVtexCategorySlug.set(null);
  }

  async saveVtexCategoryEdit(currentSlug: string): Promise<void> {
    if (!this.priceApi || typeof this.priceApi.updateVtexCategory !== 'function') {
      return;
    }

    const newSlug = this.editVtexCategorySlug().trim().toLowerCase();
    const name = this.editVtexCategoryName().trim();
    if (!newSlug) {
      this.vtexCategoriesError.set('Category slug is required.');
      return;
    }

    this.vtexCategoriesError.set(null);
    try {
      const updated = await firstValueFrom(
        this.priceApi.updateVtexCategory(currentSlug, {
          newSlug,
          name: name || undefined,
        }),
      );
      const next = this.vtexCategories()
        .map((c) => (c.slug === currentSlug ? updated : c))
        .sort((a, b) => a.name.localeCompare(b.name));
      this.vtexCategories.set(next);
      this.editingVtexCategorySlug.set(null);
    } catch (err) {
      this.vtexCategoriesError.set(this.formatError(err));
    }
  }

  toggleVtexCategoryEnabled(category: VtexCategoryDto): void {
    this.vtexCategoriesError.set(null);
    const nextEnabled = !category.enabled;
    this.vtexCategories.set(
      this.vtexCategories().map((c) =>
        c.slug === category.slug ? { ...c, enabled: nextEnabled } : c,
      ),
    );
  }

  toggleAllVtexCategories(): void {
    const categories = this.vtexCategories();
    if (categories.length === 0) {
      return;
    }
    this.vtexCategoriesError.set(null);
    const targetEnabled = !this.allVtexCategoriesSelected();
    this.vtexCategories.set(categories.map((c) => ({ ...c, enabled: targetEnabled })));
  }

  toggleManageVtexCategories(): void {
    this.manageVtexCategories.update((v) => !v);
    this.editingVtexCategorySlug.set(null);
    this.vtexCategoriesError.set(null);
  }

  async deleteVtexCategory(slug: string): Promise<void> {
    if (!this.priceApi || typeof this.priceApi.deleteVtexCategory !== 'function') {
      return;
    }
    this.vtexCategoriesError.set(null);
    try {
      await firstValueFrom(this.priceApi.deleteVtexCategory(slug));
      const next = this.vtexCategories().filter((c) => c.slug !== slug);
      this.vtexCategories.set(next);
      if (this.editingVtexCategorySlug() === slug) {
        this.editingVtexCategorySlug.set(null);
      }
    } catch (err) {
      this.vtexCategoriesError.set(this.formatError(err));
    }
  }

  isCategorySelected(rawList: string, slug: string): boolean {
    const normalized = slug.trim().toLowerCase();
    return this.parseCommaList(rawList, false).includes(normalized);
  }

  toggleCategoryInList(target: ReturnType<typeof signal<string>>, slug: string): void {
    const normalized = slug.trim().toLowerCase();
    const current = this.parseCommaList(target(), false);
    const next = current.includes(normalized)
      ? current.filter((c) => c !== normalized)
      : [...current, normalized];
    target.set(next.join(', '));
  }

  hasTargetSyncItems(): boolean {
    return this.enabledVtexCategoriesCount() > 0;
  }

  private formatError(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      const apiMsg = (err.error as { message?: string; Message?: string } | null)?.message
        ?? (err.error as { Message?: string } | null)?.Message;
      return apiMsg || err.message;
    }
    if (err instanceof Error) {
      return err.message;
    }
    return this.i18n.t('debug.carrefourSync.errorGeneric');
  }

  private parseCommaList(raw: string, uppercase: boolean): string[] {
    return raw
      .split(',')
      .map((s) => (uppercase ? s.trim().toUpperCase() : s.trim().toLowerCase()))
      .filter((s) => s.length > 0);
  }

  private buildCarrefourSyncOptions(): CarrefourSyncOptionsPayload {
    return {
      province: this.syncProvince(),
      targetItems: [],
      maxResultsPerItem: Math.max(1, Math.min(50, Math.round(this.syncMaxResultsPerItem()))),
      targetCategories: [...this.enabledVtexCategorySlugs()],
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
      if (typeof config.maxResultsPerItem === 'number' && config.maxResultsPerItem >= 1) {
        this.syncMaxResultsPerItem.set(config.maxResultsPerItem);
      }
    } catch {
      // Non-blocking: province & maxResultsPerItem keep UI selection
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
        totalCategories: options.targetCategories?.length ?? 0,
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
    if (slug) {
      const matched = this.vtexCategories().find((c) => c.slug === slug);
      if (matched) {
        return matched.name;
      }
    }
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
    if (!this.authService.isAdmin() || !this.priceApi) {
      return;
    }

    const hasPaged = typeof this.priceApi.getSyncedProductsPaged === 'function';
    const hasLegacy = typeof this.priceApi.getSyncedProducts === 'function';
    if (!hasPaged && !hasLegacy) {
      return;
    }

    this.productsLoading.set(true);
    this.productsError.set(null);
    try {
      if (hasPaged) {
        const res = await firstValueFrom(
          this.priceApi.getSyncedProductsPaged(
            this.productsPage(),
            this.productsPageSize(),
            this.productsSearch().trim(),
          ),
        );
        this.syncedProducts.set(res.items);
        this.productsPage.set(res.page);
        this.productsPageSize.set(res.pageSize);
        this.productsTotalCount.set(res.totalCount);
        this.productsTotalPages.set(res.totalPages);
      } else {
        const items = await firstValueFrom(this.priceApi.getSyncedProducts());
        this.syncedProducts.set(items);
        this.productsTotalCount.set(items.length);
        this.productsTotalPages.set(1);
      }
    } catch {
      this.productsError.set(this.i18n.t('dataSync.products.loadError'));
    } finally {
      this.productsLoading.set(false);
    }
  }

  onProductsSearchInput(event: Event | string): void {
    const query = typeof event === 'string' ? event : (event.target as HTMLInputElement).value;
    this.productsSearch.set(query);
    this.productsPage.set(1);
    if (this.productsSearchTimer) {
      clearTimeout(this.productsSearchTimer);
    }
    this.productsSearchTimer = setTimeout(() => {
      void this.loadSyncedProducts();
    }, 250);
  }

  goToProductsPage(page: number): void {
    const total = this.productsTotalPages();
    const target = Math.max(1, Math.min(page, total));
    if (target === this.productsPage()) return;
    this.productsPage.set(target);
    this.editingProductName.set(null);
    void this.loadSyncedProducts();
  }

  onProductsPageSizeChange(event: Event | number): void {
    const nextSize = typeof event === 'number' ? event : Number((event.target as HTMLSelectElement).value);
    if (!Number.isFinite(nextSize) || nextSize < 1) return;
    this.productsPageSize.set(nextSize);
    this.productsPage.set(1);
    this.editingProductName.set(null);
    void this.loadSyncedProducts();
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
      this.productsTotalCount.update((c) => Math.max(0, c - 1));
      if (this.editingProductName() === product.productName) {
        this.editingProductName.set(null);
      }
      this.productsNotice.set(
        this.i18n.t('dataSync.products.deletedNotice', {
          product: res.productName,
          count: res.deletedObservations,
        }),
      );
      if (
        typeof this.priceApi.getSyncedProductsPaged === 'function' &&
        (this.productsTotalPages() > 1 ||
          (this.syncedProducts().length === 0 && this.productsPage() > 1))
      ) {
        if (this.syncedProducts().length === 0 && this.productsPage() > 1) {
          this.productsPage.update((p) => p - 1);
        }
        await this.loadSyncedProducts();
      }
    } catch {
      this.productsError.set(this.i18n.t('dataSync.products.deleteError'));
    } finally {
      this.deletingProductName.set(null);
    }
  }

  async deleteAllProducts(): Promise<void> {
    if (!this.priceApi || typeof this.priceApi.deleteAllSyncedProducts !== 'function') return;
    if (this.deletingAllProducts() || this.syncedProducts().length === 0) return;

    this.deletingAllProducts.set(true);
    this.productsError.set(null);
    this.productsNotice.set(null);
    try {
      const res = await firstValueFrom(this.priceApi.deleteAllSyncedProducts());
      this.syncedProducts.set([]);
      this.productsPage.set(1);
      this.productsTotalCount.set(0);
      this.productsTotalPages.set(1);
      this.editingProductName.set(null);
      this.productsNotice.set(
        `Deleted ${res.deletedProducts} products and ${res.deletedObservations} observations.`,
      );
    } catch {
      this.productsError.set(this.i18n.t('dataSync.products.deleteError'));
    } finally {
      this.deletingAllProducts.set(false);
    }
  }
}
