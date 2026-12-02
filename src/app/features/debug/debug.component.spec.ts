import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { of, Subject, throwError } from 'rxjs';
import { DebugComponent } from './debug.component';
import { PipelineService } from '../../services/pipeline/pipeline.service';
import { CameraService } from '../../services/camera/camera.service';
import { AlgorithmProfilerService } from '../../services/pipeline/profiling/algorithm-profiler.service';
import { AlgorithmMicroBenchmarksService } from '../../services/pipeline/profiling/algorithm-micro-benchmarks.service';
import { PipelineValidationService } from '../../services/pipeline/validation/pipeline-validation.service';
import { BaselineManagerService } from '../../services/pipeline/validation/baseline-manager.service';
import { AuthService } from '../../services/auth/auth.service';
import {
  CarrefourSyncJob,
  CarrefourSyncResponse,
  CarrefourSyncResult,
  PriceApiService,
} from '../../services/backend/price-api.service';
import { computed, signal } from '@angular/core';

describe('DebugComponent', () => {
  let component: DebugComponent;
  let fixture: ComponentFixture<DebugComponent>;
  let pipelineServiceMock: any;
  let profilerMock: any;
  let microbenchMock: any;
  let validatorMock: any;
  let baselineManagerMock: any;
  let priceApiMock: {
    syncCarrefour: ReturnType<typeof vi.fn>;
    getCarrefourSyncJob: ReturnType<typeof vi.fn>;
    streamCarrefourSyncJob: ReturnType<typeof vi.fn>;
    getCarrefourSyncConfig: ReturnType<typeof vi.fn>;
    saveCarrefourSyncConfig: ReturnType<typeof vi.fn>;
  };
  let isAdminSignal: ReturnType<typeof signal<boolean>>;

  beforeEach(async () => {
    const mockContext = {
      save: vi.fn(),
      restore: vi.fn(),
      clearRect: vi.fn(),
      strokeRect: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn(),
      setLineDash: vi.fn(),
      measureText: vi.fn().mockReturnValue({ width: 50 }),
      drawImage: vi.fn(),
      getImageData: vi.fn(),
    };

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      mockContext as unknown as CanvasRenderingContext2D,
    );

    const stateSignal = signal({ fullImage: undefined, detections: [], processingTimeMs: 0 } as any);

    pipelineServiceMock = {
      initialize: vi.fn().mockResolvedValue(undefined),
      execute: vi.fn(),
      state: stateSignal,
      detections: computed(() => stateSignal().detections),
      processingTimeMs: computed(() => stateSignal().processingTimeMs),
      fps: computed(() => (stateSignal().processingTimeMs > 0 ? 1000 / stateSignal().processingTimeMs : 0)),
      stageMetrics: computed(() => stateSignal().stageMetrics),
      cropsCount: computed(() => (stateSignal().detections || []).filter((d: any) => !!d.crop).length),
      hasDetections: computed(() => (stateSignal().detections || []).length > 0),
      groupedLines: computed(() => []),
      offers: computed(() => stateSignal().offers ?? []),
      debugSettings: signal({
        croppedRegions: true,
        boundingBoxes: true,
        recognizedText: true,
        canonicalText: true,
        lineGrouping: true,
      }),
    };

    const cameraServiceMock = {
      start: vi.fn().mockResolvedValue(undefined),
    };

    profilerMock = {
      profilePipeline: vi.fn().mockResolvedValue({
        timestamp: new Date().toISOString(),
        iterations: 5,
        warmupIterations: 2,
        totalDurationMs: 250,
        averagePipelineLatencyMs: 40.0,
        fps: 25.0,
        stageMetrics: {
          detector: {
            count: 5,
            minMs: 15,
            maxMs: 20,
            meanMs: 17.5,
            medianMs: 17,
            p90Ms: 19,
            p95Ms: 20,
            p99Ms: 20,
            stdDevMs: 1.5,
            opsPerSec: 57,
            totalMs: 87.5,
            percentageOfTotal: 43.8,
          },
        },
        bottleneckStage: 'detector',
        memory: {
          initialHeapMb: 50,
          finalHeapMb: 51,
          peakHeapMb: 52,
          deltaHeapMb: 1,
        },
        iterationSamples: [],
      }),
    };

    microbenchMock = {
      runAllBenchmarks: vi.fn().mockResolvedValue([
        {
          id: 'weighted-levenshtein',
          name: 'Weighted Levenshtein Similarity',
          category: 'nlp',
          iterations: 30,
          stats: { meanMs: 0.05, p95Ms: 0.1, opsPerSec: 20000 },
          memoryDeltaMb: 0,
          throughputDescription: '20000 ops/sec',
        },
      ]),
    };

    validatorMock = {
      validate: vi.fn().mockReturnValue({
        timestamp: new Date().toISOString(),
        overallPassed: true,
        hasWarnings: false,
        score: 100,
        comparisons: [],
        regressionsCount: 0,
        improvementsCount: 1,
        summaryMarkdown: 'PASS',
      }),
    };

    baselineManagerMock = {
      getBaseline: vi.fn().mockResolvedValue({
        version: '1.0.0',
        metrics: {
          detection: { f1Score: 0.9, averageIoU: 0.8 },
          recognition: { exactMatchRatio: 0.85, characterErrorRate: 0.07 },
          performance: { averagePipelineLatencyMs: 45.0, fps: 22.0 },
        },
      }),
      createBaselineFromReports: vi.fn().mockReturnValue({}),
      saveBaseline: vi.fn(),
    };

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
    };

    isAdminSignal = signal(true);

    await TestBed.configureTestingModule({
      imports: [DebugComponent],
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
        { provide: PipelineService, useValue: pipelineServiceMock },
        { provide: CameraService, useValue: cameraServiceMock },
        { provide: AlgorithmProfilerService, useValue: profilerMock },
        { provide: AlgorithmMicroBenchmarksService, useValue: microbenchMock },
        { provide: PipelineValidationService, useValue: validatorMock },
        { provide: BaselineManagerService, useValue: baselineManagerMock },
        { provide: PriceApiService, useValue: priceApiMock },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(DebugComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create debug component', () => {
    expect(component).toBeTruthy();
  });

  it('should toggle debug settings via pipeline service signal', () => {
    const initialVal = pipelineServiceMock.debugSettings().boundingBoxes;
    component.toggle('boundingBoxes');
    expect(pipelineServiceMock.debugSettings().boundingBoxes).toBe(!initialVal);
  });

  it('should render individual pipeline stage metrics from pipeline state', () => {
    pipelineServiceMock.state.set({
      fullImage: undefined,
      detections: [],
      processingTimeMs: 42.5,
      stageMetrics: {
        detector: 12.3,
        detectorFilter: 1.1,
        cropper: 4.2,
        recognizer: 20.4,
        dictionary: 3.0,
        lineGrouping: 1.5,
      },
    });
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    const statsText = compiled.querySelector('.stats')?.textContent;

    expect(statsText).toContain('Total: 42.5 ms (23.5 FPS)');
    expect(statsText).toContain('Detector Time: 12.3 ms');
    expect(statsText).toContain('Filter Time: 1.1 ms');
    expect(statsText).toContain('Cropper Time: 4.2 ms');
    expect(statsText).toContain('Recognizer Time: 20.4 ms');
    expect(statsText).toContain('Dictionary Time: 3 ms');
    expect(statsText).toContain('Line Grouping Time: 1.5 ms');
  });

  it('should update memory stats when performance.memory is available', () => {
    const memoryObj = {
      usedJSHeapSize: 50 * 1024 * 1024,
      totalJSHeapSize: 100 * 1024 * 1024,
      jsHeapSizeLimit: 2048 * 1024 * 1024,
    };
    vi.stubGlobal('performance', { memory: memoryObj });

    component.updateMemoryStats();
    fixture.detectChanges();

    expect(component.currentHeapMb()).toBeCloseTo(50, 1);
    expect(component.totalHeapMb()).toBeCloseTo(100, 1);
    expect(component.limitHeapMb()).toBeCloseTo(2048, 0);

    const memoryPanelText = (fixture.nativeElement as HTMLElement).querySelector('.memory')?.textContent;
    expect(memoryPanelText).toContain('Used Heap: 50.0 MB');
    expect(memoryPanelText).toContain('Peak Heap: 50.0 MB');
    expect(memoryPanelText).toContain('Total Heap: 100.0 MB');

    vi.unstubAllGlobals();
  });

  it('should run profiling session and validate performance without mock dataset metrics', async () => {
    component.activeTab.set('profiler');
    await component.runProfilingSession();
    fixture.detectChanges();

    expect(profilerMock.profilePipeline).toHaveBeenCalled();
    expect(component.profileReport()).not.toBeNull();
    expect(component.profileReport()?.bottleneckStage).toBe('detector');
    expect(validatorMock.validate).toHaveBeenCalledWith(
      null,
      component.profileReport(),
      component.activeBaseline(),
    );
    expect(component.validationReport()?.overallPassed).toBe(true);
  });

  it('should save baseline using real profile report and active baseline without mock dataset', async () => {
    component.activeTab.set('profiler');
    await component.runProfilingSession();
    const existing = component.activeBaseline();
    component.saveAsNewBaseline();

    expect(baselineManagerMock.createBaselineFromReports).toHaveBeenCalledWith(
      null,
      component.profileReport(),
      'User-saved Profiler Baseline',
      existing,
    );
    expect(baselineManagerMock.saveBaseline).toHaveBeenCalled();
  });

  it('should run micro-benchmarks and populate micro-bench results', async () => {
    component.activeTab.set('microbench');
    await component.runMicroBenchmarks();
    fixture.detectChanges();

    expect(microbenchMock.runAllBenchmarks).toHaveBeenCalled();
    expect(component.microBenchResults().length).toBe(1);
    expect(component.microBenchResults()[0].id).toBe('weighted-levenshtein');
  });

  it('should not render debug studio for non-admin users', () => {
    isAdminSignal.set(false);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.debug-studio')).toBeNull();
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
    component.syncTargetItems.set(['TOMATE', 'ASADO']);
    component.syncProduce.set(false);

    await component.triggerCarrefourSync();
    fixture.detectChanges();

    expect(priceApiMock.syncCarrefour).toHaveBeenCalledWith({
      province: 'MZA',
      targetItems: ['TOMATE', 'ASADO'],
      maxResultsPerItem: 8,
      targetCategories: ['carnes-y-pescados'],
    });
    const panelText = (fixture.nativeElement as HTMLElement).querySelector('.carrefour-sync')?.textContent;
    expect(panelText).toContain('4 / 6');
    expect(panelText).toContain('25');
    expect(panelText).toContain('100');
  });

  it('should add, remove, and reset editable VTEX target items and persist config', () => {
    component.syncTargetItems.set(['TOMATE']);
    component.newSyncItemInput.set('  palta ');
    component.addSyncTargetItem();

    expect(component.syncTargetItems()).toEqual(['TOMATE', 'PALTA']);
    expect(component.newSyncItemInput()).toBe('');
    expect(priceApiMock.saveCarrefourSyncConfig).toHaveBeenCalled();

    component.removeSyncTargetItem('TOMATE');
    expect(component.syncTargetItems()).toEqual(['PALTA']);

    component.resetSyncTargetItems();
    expect(component.syncTargetItems()).toContain('TOMATE');
    expect(component.syncTargetItems()).toContain('MORRON');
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

    const progressPanel = (fixture.nativeElement as HTMLElement).querySelector('.sync-progress-card')?.textContent ?? '';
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
    component.syncTargetItems.set([]);

    await component.triggerCarrefourSync();
    expect(priceApiMock.syncCarrefour).not.toHaveBeenCalled();
  });
});
