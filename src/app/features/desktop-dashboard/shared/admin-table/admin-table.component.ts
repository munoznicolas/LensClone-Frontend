import { Component, ViewEncapsulation, computed, input, output } from '@angular/core';

@Component({
  selector: 'app-admin-table',
  standalone: true,
  imports: [],
  templateUrl: './admin-table.component.html',
  styleUrl: './admin-table.component.css',
  encapsulation: ViewEncapsulation.None,
})
export class AdminTableComponent {
  readonly title = input.required<string>();
  readonly subtitle = input<string | null>(null);
  readonly searchValue = input<string>('');
  readonly searchPlaceholder = input<string>('Search...');
  readonly showSearch = input<boolean>(true);
  readonly loading = input<boolean>(false);
  readonly loadingText = input<string>('Loading...');
  readonly empty = input<boolean>(false);
  readonly emptyText = input<string>('No items found.');
  readonly notice = input<string | null>(null);
  readonly error = input<string | null>(null);

  readonly showPagination = input<boolean>(false);
  readonly page = input<number>(1);
  readonly pageSize = input<number>(25);
  readonly totalCount = input<number>(0);
  readonly totalPages = input<number>(1);
  readonly itemCount = input<number>(0);
  readonly pageSizes = input<readonly number[]>([10, 25, 50, 100]);

  readonly searchChange = output<string>();
  readonly pageChange = output<number>();
  readonly pageSizeChange = output<number>();

  readonly rangeStart = computed(() =>
    this.totalCount() === 0 ? 0 : (this.page() - 1) * this.pageSize() + 1,
  );

  readonly rangeEnd = computed(() =>
    Math.min(this.totalCount(), (this.page() - 1) * this.pageSize() + this.itemCount()),
  );

  onSearchInput(event: Event): void {
    this.searchChange.emit((event.target as HTMLInputElement).value);
  }

  onPageSizeSelect(event: Event): void {
    const nextSize = Number((event.target as HTMLSelectElement).value);
    if (Number.isFinite(nextSize) && nextSize >= 1) {
      this.pageSizeChange.emit(nextSize);
    }
  }

  goToPage(target: number): void {
    const clamped = Math.max(1, Math.min(target, this.totalPages()));
    if (clamped !== this.page()) {
      this.pageChange.emit(clamped);
    }
  }
}
