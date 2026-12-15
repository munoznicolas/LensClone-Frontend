import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { of, Subject, throwError } from 'rxjs';
import { CarrefourSyncComponent } from './carrefour-sync.component';
import { AuthService } from '../../../services/auth/auth.service';
import {
  CarrefourSyncJob,
  CarrefourSyncResponse,
  CarrefourSyncResult,
  PriceApiService,
} from '../../../services/backend/price-api.service';

describe('CarrefourSyncComponent', () => {
  let component: CarrefourSyncComponent;
  let fixture: ComponentFixture<CarrefourSyncComponent>;
  let priceApiMock: {
    syncCarrefour: ReturnType<typeof vi.fn>;
    getCarrefourSyncJob: ReturnType<typeof vi.fn>;
    streamCarrefourSyncJob: ReturnType<typeof vi.fn>;
    getCarrefourSyncConfig: ReturnType<typeof vi.fn>;
    saveCarrefourSyncConfig: ReturnType<typeof vi.fn>;
    getSyncedProducts: ReturnType<typeof vi.fn>;
    updateSyncedProduct: ReturnType<typeof vi.fn>;
    deleteSyncedProduct: ReturnType<typeof vi.fn>;
    getTargetItems: ReturnType<typeof vi.fn>;
    createTargetItem: ReturnType<typeof vi.fn>;
    updateTargetItem: ReturnType<typeof vi.fn>;
    deleteTargetItem: ReturnType<typeof vi.fn>;
    getHeaderDictionary: ReturnType<typeof vi.fn>;
    getQuantityDictionary: ReturnType<typeof vi.fn>;
  };
  let isAdminSignal: ReturnType<typeof signal<boolean>>;

  beforeEach(async () => {
    priceApiMock = {
      syncCarrefour: vi.fn(),
      getCarrefourSyncJob: vi.fn(),
      streamCarrefourSyncJob: vi.fn(),
      getCarrefourSyncConfig: vi.fn().mockReturnValue(
        of({
          province: 'CABA',
          targetItems: ['TOMATE', 'PAPA'],
          maxResultsPerItem: 5,
          targetCategories: ['carnes-y-pescados', 'frutas-y-verduras'],
        }),
      ),
      saveCarrefourSyncConfig: vi.fn().mockImplementation((cfg) => of(cfg)),
      getSyncedProducts: vi.fn().mockReturnValue(
        of([
          {
            id: 'p1',
            productName: 'TOMATE',
            category: 'Produce',
            basePrice: 2400,
            unit: 'kg',
            createdAt: '2026-12-01T10:00:00Z',
          },
          {
            id: 'p2',
            productName: 'ASADO',
            category: 'Meat',
            basePrice: 8900,
            unit: 'kg',
            createdAt: '2026-12-01T10:00:00Z',
          },
        ]),
      ),
      updateSyncedProduct: vi.fn().mockImplementation((payload) =>
        of({
          id: 'p1',
          ...payload,
          createdAt: '2026-12-01T10:00:00Z',
        }),
      ),
      deleteSyncedProduct: vi.fn().mockImplementation((productName: string) =>
        of({ productName, deletedObservations: 3 }),
      ),
      getTargetItems: vi.fn().mockReturnValue(
        of([
          { name: 'TOMATE', aliases: ['TOMATE', 'TOMATES'], categories: ['frutas-y-verduras'] },
          { name: 'PAPA', aliases: ['PAPA', 'PAPAS'], categories: ['frutas-y-verduras'] },
        ]),
      ),
      createTargetItem: vi.fn().mockImplementation((payload) =>
        of({
          name: payload.name,
          aliases: payload.aliases?.length ? payload.aliases : [payload.name],
          categories: payload.categories ?? [],
        }),
      ),
      updateTargetItem: vi.fn().mockImplementation((name, payload) =>
        of({
          name,
          aliases: payload.aliases ?? [name],
          categories: payload.categories ?? [],
        }),
      ),
      deleteTargetItem: vi.fn().mockReturnValue(of(void 0)),
      getHeaderDictionary: vi.fn().mockReturnValue(of([])),
      getQuantityDictionary: vi.fn().mockReturnValue(of([])),
    };

    isAdminSignal = signal(true);

    await TestBed.configureTestingModule({
      imports: [CarrefourSyncComponent],
      providers: [
        {
          provide: AuthService,
          useValue: {
            isAdmin: isAdminSignal.asReadonly(),
            isAuthenticated: isAdminSignal.asReadonly(),
            currentUser: signal(null),
            authError: signal(null),
          },
        },
        { provide: PriceApiService, useValue: priceApiMock },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CarrefourSyncComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should not render panel for non-admin users', () => {
    isAdminSignal.set(false);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.carrefour-sync')).toBeNull();
  });

  it('should trigger Carrefour sync with selected province and editable target items for admin users', async () => {
    const syncResult: CarrefourSyncResult = {
      storesDiscovered: 6,
      storesSynced: 4,
      productsUpserted: 25,
      observationsCreated: 100,
      errors: [],
      duration: '00:00:04.2000000',
    };
    priceApiMock.syncCarrefour.mockReturnValue(of({ mode: 'completed', result: syncResult }));

    component.syncProvince.set('MZA');
    component.syncMaxResultsPerItem.set(8);
    component.targetItems.set([
      { name: 'TOMATE', aliases: ['TOMATE'], categories: ['frutas-y-verduras'] },
      { name: 'ASADO', aliases: ['ASADO'], categories: ['carnes-y-pescados'] },
    ]);

    await component.triggerCarrefourSync();
    fixture.detectChanges();

    expect(priceApiMock.syncCarrefour).toHaveBeenCalledWith({
      province: 'MZA',
      targetItems: ['TOMATE', 'ASADO'],
      maxResultsPerItem: 8,
      targetCategories: [],
    });
    const panelText = (fixture.nativeElement as HTMLElement).querySelector('.carrefour-sync')?.textContent;
    expect(panelText).toContain('4 / 6');
    expect(panelText).toContain('25');
    expect(panelText).toContain('100');
  });

  it('should add, update, and delete DB-backed target items', async () => {
    component.targetItems.set([{ name: 'TOMATE', aliases: ['TOMATE'], categories: [] }]);
    component.newSyncItemInput.set('  palta ');
    component.newSyncItemAliasesInput.set('PALTA, PALTAS');
    component.newSyncItemCategoriesInput.set('frutas-y-verduras');
    await component.addSyncTargetItem();

    expect(priceApiMock.createTargetItem).toHaveBeenCalledWith({
      name: 'PALTA',
      aliases: ['PALTA', 'PALTAS'],
      categories: ['frutas-y-verduras'],
    });
    expect(component.syncTargetItems()).toEqual(['PALTA', 'TOMATE']);
    expect(component.newSyncItemInput()).toBe('');

    await component.removeSyncTargetItem('TOMATE');
    expect(priceApiMock.deleteTargetItem).toHaveBeenCalledWith('TOMATE');
    expect(component.syncTargetItems()).toEqual(['PALTA']);
  });

  it('should stream async queued job stage progress and ETA until Completed and display final counts', async () => {
    const stream$ = new Subject<CarrefourSyncJob>();
    priceApiMock.syncCarrefour.mockReturnValue(
      of({
        mode: 'queued',
        jobId: 'job_99',
        status: 'Queued',
        message: 'Queued',
      } satisfies CarrefourSyncResponse),
    );
    priceApiMock.streamCarrefourSyncJob.mockReturnValue(stream$.asObservable());

    await component.triggerCarrefourSync();
    fixture.detectChanges();

    expect(priceApiMock.streamCarrefourSyncJob).toHaveBeenCalledWith('job_99');
    expect(component.carrefourSyncJob()?.status).toBe('Queued');
    expect(component.carrefourSyncing()).toBe(true);

    stream$.next({
      jobId: 'job_99',
      status: 'Running',
      stage: 'SyncingCategories',
      currentCategory: 'carnes-y-pescados',
      completedCategories: 0,
      totalCategories: 2,
      progressPercent: 52,
      progressVersion: 3,
      estimatedRemainingSeconds: 75,
      requestedAt: '2026-12-01T18:00:00Z',
      storesDiscovered: 5,
      storesSynced: 3,
      productsUpserted: 10,
      observationsCreated: 30,
      errors: [],
    });
    fixture.detectChanges();

    const progressPanel =
      (fixture.nativeElement as HTMLElement).querySelector('.sync-progress-card')?.textContent ?? '';
    expect(component.carrefourSyncJob()?.status).toBe('Running');
    expect(progressPanel).toContain('52%');
    expect(progressPanel).toContain('~1 m 15 s');

    stream$.next({
      jobId: 'job_99',
      status: 'Completed',
      stage: 'Completed',
      progressPercent: 100,
      progressVersion: 4,
      estimatedRemainingSeconds: 0,
      requestedAt: '2026-12-01T18:00:00Z',
      storesDiscovered: 5,
      storesSynced: 3,
      productsUpserted: 14,
      observationsCreated: 42,
      errors: [],
      duration: '00:00:08',
    });
    stream$.complete();
    fixture.detectChanges();

    expect(component.carrefourSyncing()).toBe(false);
    expect(component.carrefourSyncJob()).toBeNull();
    expect(component.carrefourSyncResult()?.observationsCreated).toBe(42);
  });

  it('should display an error alert when Carrefour sync fails', async () => {
    priceApiMock.syncCarrefour.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 504 })),
    );

    await component.triggerCarrefourSync();
    fixture.detectChanges();

    const errText = (fixture.nativeElement as HTMLElement).querySelector('.carrefour-sync .sync-error')?.textContent;
    expect(errText).toContain('HTTP 504');
  });

  it('should ignore duplicate Carrefour sync triggers while already syncing', async () => {
    const pending$ = new Subject<CarrefourSyncResponse>();
    priceApiMock.syncCarrefour.mockReturnValue(pending$.asObservable());

    const first = component.triggerCarrefourSync();
    const second = component.triggerCarrefourSync();

    expect(priceApiMock.syncCarrefour).toHaveBeenCalledTimes(1);
    expect(component.carrefourSyncing()).toBe(true);

    pending$.next({
      mode: 'completed',
      result: {
        storesDiscovered: 1,
        storesSynced: 1,
        productsUpserted: 1,
        observationsCreated: 1,
        errors: [],
        duration: '00:00:01',
      },
    });
    pending$.complete();
    await Promise.all([first, second]);

    expect(component.carrefourSyncing()).toBe(false);
  });

  it('should block triggerCarrefourSync when target items list is empty', async () => {
    component.targetItems.set([]);

    await component.triggerCarrefourSync();
    expect(priceApiMock.syncCarrefour).not.toHaveBeenCalled();
  });

  it('should load, filter, inline-edit, and cascade-delete synced products', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.syncedProducts().length).toBe(2);

    component.productsSearch.set('tom');
    expect(component.filteredSyncedProducts().map((p) => p.productName)).toEqual(['TOMATE']);
    component.productsSearch.set('');

    const tomate = component.syncedProducts()[0];
    component.startEditProduct(tomate);
    component.editCategory.set('Verduras');
    component.editBasePrice.set('2750');
    component.editUnit.set('1 kg');
    await component.saveEditProduct(tomate);
    fixture.detectChanges();

    expect(priceApiMock.updateSyncedProduct).toHaveBeenCalledWith({
      productName: 'TOMATE',
      category: 'Verduras',
      basePrice: 2750,
      unit: '1 kg',
    });
    expect(component.editingProductName()).toBeNull();
    expect(component.syncedProducts()[0].basePrice).toBe(2750);

    await component.deleteProduct(tomate);
    fixture.detectChanges();

    expect(priceApiMock.deleteSyncedProduct).toHaveBeenCalledWith('TOMATE');
    expect(component.syncedProducts().map((p) => p.productName)).toEqual(['ASADO']);
    expect(component.productsNotice()).toContain('3');
  });
});
