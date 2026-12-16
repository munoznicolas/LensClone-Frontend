import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { of } from 'rxjs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { OcrDictionariesComponent } from './ocr-dictionaries.component';
import { AuthService } from '../../../services/auth/auth.service';
import { PriceApiService } from '../../../services/backend/price-api.service';
import { DictionaryMatcherService } from '../../../services/text-detection/dictionary/dictionary-matcher.service';
import { DictionarySyncService } from '../../../services/text-detection/dictionary/dictionary-sync.service';

describe('OcrDictionariesComponent', () => {
  let fixture: ComponentFixture<OcrDictionariesComponent>;
  let component: OcrDictionariesComponent;
  let isAdminSignal: ReturnType<typeof signal<boolean>>;
  let priceApiMock: {
    getTargetItems: ReturnType<typeof vi.fn>;
    createTargetItem: ReturnType<typeof vi.fn>;
    updateTargetItem: ReturnType<typeof vi.fn>;
    deleteTargetItem: ReturnType<typeof vi.fn>;
    getHeaderDictionary: ReturnType<typeof vi.fn>;
    upsertHeaderDictionary: ReturnType<typeof vi.fn>;
    deleteHeaderDictionary: ReturnType<typeof vi.fn>;
    getQuantityDictionary: ReturnType<typeof vi.fn>;
    upsertQuantityDictionary: ReturnType<typeof vi.fn>;
    deleteQuantityDictionary: ReturnType<typeof vi.fn>;
    getTargetItemCandidates: ReturnType<typeof vi.fn>;
    importTargetItems: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    isAdminSignal = signal(true);
    priceApiMock = {
      getTargetItems: vi.fn().mockReturnValue(
        of([{ name: 'TOMATE', aliases: ['TOMATE', 'TOMATES'], categories: [] }]),
      ),
      createTargetItem: vi.fn().mockImplementation((payload) =>
        of({ name: payload.name, aliases: payload.aliases ?? [payload.name], categories: [] }),
      ),
      updateTargetItem: vi.fn().mockImplementation((name, payload) =>
        of({ name, aliases: payload.aliases ?? [name], categories: payload.categories ?? [] }),
      ),
      deleteTargetItem: vi.fn().mockReturnValue(of(void 0)),
      getHeaderDictionary: vi.fn().mockReturnValue(of([])),
      upsertHeaderDictionary: vi.fn(),
      deleteHeaderDictionary: vi.fn(),
      getQuantityDictionary: vi.fn().mockReturnValue(of([])),
      upsertQuantityDictionary: vi.fn(),
      deleteQuantityDictionary: vi.fn(),
      getTargetItemCandidates: vi.fn().mockReturnValue(
        of([
          {
            name: 'ACELGA',
            aliases: ['ACELGA', 'ACELGA CORTADA'],
            categories: ['produce'],
            sourceCount: 5,
            sampleProducts: ['ACELGA X KG.', 'ACELGA CORTADA 300 GRS'],
            alreadyInDictionary: false,
          },
        ]),
      ),
      importTargetItems: vi.fn().mockReturnValue(
        of({
          createdCount: 1,
          updatedCount: 0,
          items: [
            { name: 'ACELGA', aliases: ['ACELGA', 'ACELGA CORTADA'], categories: ['produce'] },
            { name: 'TOMATE', aliases: ['TOMATE', 'TOMATES'], categories: [] },
          ],
        }),
      ),
    };

    await TestBed.configureTestingModule({
      imports: [OcrDictionariesComponent],
      providers: [
        { provide: AuthService, useValue: { isAdmin: isAdminSignal } },
        { provide: PriceApiService, useValue: priceApiMock },
        {
          provide: DictionaryMatcherService,
          useValue: {
            setTargetItems: vi.fn(),
            setHeaderDictionary: vi.fn(),
            setQuantityDictionary: vi.fn(),
          },
        },
        {
          provide: DictionarySyncService,
          useValue: { invalidateStaticCaches: vi.fn() },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(OcrDictionariesComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should not render for non-admin users', () => {
    isAdminSignal.set(false);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="candidates-workspace"]')).toBeNull();
  });

  it('should extract and import product dictionary candidates in wide workspace', async () => {
    await component.loadTargetItemCandidates();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const workspace = host.querySelector('[data-testid="candidates-workspace"]');
    expect(workspace).not.toBeNull();
    expect(workspace?.textContent).toContain('5×');
    expect(component.selectedCandidatesCount()).toBe(1);

    await component.importSelectedCandidates();
    fixture.detectChanges();

    expect(priceApiMock.importTargetItems).toHaveBeenCalledWith([
      {
        name: 'ACELGA',
        aliases: ['ACELGA', 'ACELGA CORTADA'],
        categories: ['produce'],
      },
    ]);
    expect(component.targetItems().map((t) => t.name)).toEqual(['ACELGA', 'TOMATE']);
  });
});
