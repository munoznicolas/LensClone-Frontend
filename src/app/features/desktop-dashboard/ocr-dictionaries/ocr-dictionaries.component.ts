import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../../services/auth/auth.service';
import {
  HeaderDictionaryEntryDto,
  PriceApiService,
  QuantityDictionaryEntryDto,
  TargetItemDto,
} from '../../../services/backend/price-api.service';
import { DictionaryMatcherService } from '../../../services/text-detection/dictionary/dictionary-matcher.service';
import { DictionarySyncService } from '../../../services/text-detection/dictionary/dictionary-sync.service';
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
  selector: 'app-ocr-dictionaries',
  standalone: true,
  imports: [AdminTableComponent],
  templateUrl: './ocr-dictionaries.component.html',
  styleUrl: './ocr-dictionaries.component.css',
})
export class OcrDictionariesComponent implements OnInit {
  readonly authService = inject(AuthService);
  private readonly priceApi = inject(PriceApiService, { optional: true });
  private readonly dictionaryMatcher = inject(DictionaryMatcherService, { optional: true });
  private readonly dictionarySync = inject(DictionarySyncService, { optional: true });

  readonly targetItems = signal<TargetItemDto[]>([]);
  readonly targetItemsLoading = signal<boolean>(false);
  readonly targetItemsError = signal<string | null>(null);
  readonly productSearch = signal<string>('');
  readonly newItemName = signal<string>('');
  readonly newItemAliases = signal<string>('');
  readonly editingTargetItemName = signal<string | null>(null);
  readonly editTargetItemAliases = signal<string>('');
  readonly editTargetItemCategories = signal<string>('');

  readonly headerEntries = signal<HeaderDictionaryEntryDto[]>([]);
  readonly newHeaderCategory = signal<string>('');
  readonly newHeaderAliases = signal<string>('');
  readonly quantityEntries = signal<QuantityDictionaryEntryDto[]>([]);
  readonly newQuantityValue = signal<string>('');
  readonly newQuantityUnit = signal<string>('kg');
  readonly newQuantityAliases = signal<string>('');
  readonly dictionaryAdminError = signal<string | null>(null);

  readonly candidatesLoading = signal<boolean>(false);
  readonly candidatesImporting = signal<boolean>(false);
  readonly candidatesLoaded = signal<boolean>(false);
  readonly candidatesSearch = signal<string>('');
  readonly candidatesPage = signal<number>(1);
  readonly candidatesPageSize = signal<number>(25);
  readonly targetCandidates = signal<EditableTargetCandidate[]>([]);

  readonly filteredTargetItems = computed(() => {
    const q = this.productSearch().trim().toLowerCase();
    const list = this.targetItems();
    if (!q) return list;
    return list.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        (item.aliases ?? []).some((a) => a.toLowerCase().includes(q)),
    );
  });

  readonly filteredCandidates = computed(() => {
    const q = this.candidatesSearch().trim().toLowerCase();
    const list = this.targetCandidates();
    if (!q) return list;
    return list.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.aliasesText.toLowerCase().includes(q) ||
        c.sampleProducts.some((s) => s.toLowerCase().includes(q)),
    );
  });

  readonly candidatesTotalPages = computed(() => {
    const total = this.filteredCandidates().length;
    return total === 0 ? 1 : Math.ceil(total / this.candidatesPageSize());
  });

  readonly pagedCandidates = computed(() => {
    const page = Math.min(this.candidatesPage(), this.candidatesTotalPages());
    const size = this.candidatesPageSize();
    const start = (page - 1) * size;
    return this.filteredCandidates().slice(start, start + size);
  });

  readonly selectedCandidatesCount = computed(
    () => this.targetCandidates().filter((c) => c.selected).length,
  );

  readonly allFilteredCandidatesSelected = computed(() => {
    const visible = this.filteredCandidates();
    return visible.length > 0 && visible.every((c) => c.selected);
  });

  async ngOnInit(): Promise<void> {
    if (!this.authService.isAdmin()) return;
    await Promise.all([this.loadTargetItems(), this.loadOcrDictionaries()]);
  }

  onTextSignalInput(target: ReturnType<typeof signal<string>>, event: Event): void {
    target.set((event.target as HTMLInputElement).value);
  }

  async loadTargetItems(): Promise<void> {
    if (!this.priceApi || typeof this.priceApi.getTargetItems !== 'function') return;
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

  async addTargetItem(): Promise<void> {
    const raw = this.newItemName().trim().toUpperCase();
    if (!raw || !this.priceApi || typeof this.priceApi.createTargetItem !== 'function') return;

    this.targetItemsError.set(null);
    const aliases = this.parseCommaList(this.newItemAliases(), true);
    try {
      const created = await firstValueFrom(
        this.priceApi.createTargetItem({ name: raw, aliases, categories: [] }),
      );
      const updated = [...this.targetItems(), created].sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      this.targetItems.set(updated);
      this.dictionaryMatcher?.setTargetItems(updated);
      this.newItemName.set('');
      this.newItemAliases.set('');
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

  async removeTargetItem(name: string): Promise<void> {
    if (!this.priceApi || typeof this.priceApi.deleteTargetItem !== 'function') return;
    this.targetItemsError.set(null);
    try {
      await firstValueFrom(this.priceApi.deleteTargetItem(name));
      const updated = this.targetItems().filter((entry) => entry.name !== name);
      this.targetItems.set(updated);
      this.dictionaryMatcher?.setTargetItems(updated);
      if (this.editingTargetItemName() === name) {
        this.editingTargetItemName.set(null);
      }
    } catch (err) {
      this.targetItemsError.set(this.formatError(err));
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
      this.candidatesLoaded.set(true);
      this.candidatesPage.set(1);
    } catch (err) {
      this.targetItemsError.set(this.formatError(err));
    } finally {
      this.candidatesLoading.set(false);
    }
  }

  onCandidatesSearchChange(query: string): void {
    this.candidatesSearch.set(query);
    this.candidatesPage.set(1);
  }

  onCandidatesPageChange(page: number): void {
    this.candidatesPage.set(Math.max(1, Math.min(page, this.candidatesTotalPages())));
  }

  onCandidatesPageSizeChange(size: number): void {
    this.candidatesPageSize.set(size);
    this.candidatesPage.set(1);
  }

  toggleCandidateSelected(candidate: EditableTargetCandidate): void {
    this.targetCandidates.update((list) =>
      list.map((c) => (c === candidate ? { ...c, selected: !c.selected } : c)),
    );
  }

  toggleAllFilteredCandidates(): void {
    const visible = new Set(this.filteredCandidates());
    const nextSelected = !this.allFilteredCandidatesSelected();
    this.targetCandidates.update((list) =>
      list.map((c) => (visible.has(c) ? { ...c, selected: nextSelected } : c)),
    );
  }

  updateCandidateField(
    candidate: EditableTargetCandidate,
    field: 'name' | 'aliasesText',
    event: Event,
  ): void {
    const value = (event.target as HTMLInputElement).value;
    this.targetCandidates.update((list) =>
      list.map((c) => (c === candidate ? { ...c, [field]: value } : c)),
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
      await this.loadTargetItemCandidates();
    } catch (err) {
      this.targetItemsError.set(this.formatError(err));
    } finally {
      this.candidatesImporting.set(false);
    }
  }

  private parseCommaList(raw: string, uppercase: boolean): string[] {
    return Array.from(
      new Set(
        raw
          .split(',')
          .map((s) => (uppercase ? s.trim().toUpperCase() : s.trim().toLowerCase()))
          .filter((s) => s.length > 0),
      ),
    );
  }

  private formatError(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      if (err.error && typeof err.error === 'object' && 'message' in err.error) {
        return String(err.error.message);
      }
      return err.message || `HTTP ${err.status}`;
    }
    if (err instanceof Error) return err.message;
    return String(err);
  }
}
