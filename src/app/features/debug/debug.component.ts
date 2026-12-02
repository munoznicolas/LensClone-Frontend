import { Component, OnInit, OnDestroy, signal, Optional, inject } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom, Subscription } from 'rxjs';
import { LensComponent } from '../lens/lens.component';
import { AuthService } from '../../services/auth/auth.service';
import {
  ARGENTINA_PROVINCES,
  DEFAULT_ARGENTINA_PROVINCE,
} from '../../services/backend/argentina-provinces';
import {
  CarrefourSyncJob,
  CarrefourSyncOptionsPayload,
  CarrefourSyncResult,
  PriceApiService,
} from '../../services/backend/price-api.service';
import {
  DEFAULT_GROCERY_WORDS,
  DictionaryMatcherService,
} from '../../services/text-detection/dictionary/dictionary-matcher.service';
import { I18nService } from '../../services/i18n/i18n.service';
import { PipelineService } from '../../services/pipeline/pipeline.service';
import { DebugSettings } from './debug-settings';
import { CropCanvasComponent } from './crop-canvas.component';
import { AlgorithmProfilerService } from '../../services/pipeline/profiling/algorithm-profiler.service';
import { AlgorithmMicroBenchmarksService } from '../../services/pipeline/profiling/algorithm-micro-benchmarks.service';
import { PipelineValidationService } from '../../services/pipeline/validation/pipeline-validation.service';
import { BaselineManagerService } from '../../services/pipeline/validation/baseline-manager.service';
import { DatasetBenchmarkRunnerService } from '../../services/pipeline/benchmark/dataset-benchmark-runner.service';
import { MicroBenchmarkResult, ProfilingSessionReport } from '../../services/pipeline/profiling/profiler.types';
import { GoldenBaseline, ValidationReport } from '../../services/pipeline/validation/validation.types';

type DebugSettingKey = keyof DebugSettings & string;

interface DebugControl {
  key: DebugSettingKey;
  label: string;
}

@Component({
  selector: 'app-debug',
  imports: [DecimalPipe, LensComponent, CropCanvasComponent],
  templateUrl: './debug.component.html',
  styleUrl: './debug.component.css',
})
export class DebugComponent implements OnInit, OnDestroy {
  readonly authService = inject(AuthService);
  readonly i18n = inject(I18nService);

  readonly controls: DebugControl[] = [
    { key: 'boundingBoxes', label: 'Bounding Boxes' },
    { key: 'croppedRegions', label: 'Cropped Regions' },
    { key: 'recognizedText', label: 'Recognized Text' },
    { key: 'canonicalText', label: 'Canonical Text' },
    { key: 'lineGrouping', label: 'Line Grouping' },
  ];

  readonly initialHeapMb = signal<number | null>(null);
  readonly currentHeapMb = signal<number | null>(null);
  readonly totalHeapMb = signal<number | null>(null);
  readonly limitHeapMb = signal<number | null>(null);
  readonly peakHeapMb = signal<number | null>(null);

  readonly activeTab = signal<'crops' | 'text' | 'grouping' | 'profiler' | 'microbench'>('crops');

  // Profiling & Validation signals
  readonly isProfiling = signal<boolean>(false);
  readonly profilingStatus = signal<string>('');
  readonly profilingIterations = signal<number>(5);
  readonly profileReport = signal<ProfilingSessionReport | null>(null);
  readonly validationReport = signal<ValidationReport | null>(null);
  readonly activeBaseline = signal<GoldenBaseline | null>(null);

  // Micro-benchmarks signals
  readonly isRunningMicroBench = signal<boolean>(false);
  readonly microBenchResults = signal<MicroBenchmarkResult[]>([]);

  // Carrefour sync signals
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

  private readonly priceApi = inject(PriceApiService, { optional: true });
  private readonly dictionaryMatcher = inject(DictionaryMatcherService, { optional: true });
  private intervalId?: number;
  private syncStreamSub?: Subscription;

  constructor(
    readonly pipeline: PipelineService,
    @Optional() private readonly profiler?: AlgorithmProfilerService,
    @Optional() private readonly microbench?: AlgorithmMicroBenchmarksService,
    @Optional() private readonly validator?: PipelineValidationService,
    @Optional() private readonly baselineManager?: BaselineManagerService,
    @Optional() private readonly benchmarkRunner?: DatasetBenchmarkRunnerService,
  ) {}

  async ngOnInit(): Promise<void> {
    if (!this.authService.isAdmin()) {
      return;
    }
    this.updateMemoryStats();
    if (typeof window !== 'undefined') {
      this.intervalId = window.setInterval(() => this.updateMemoryStats(), 1000);
    }
    if (this.baselineManager) {
      const base = await this.baselineManager.getBaseline();
      this.activeBaseline.set(base);
    }
    await this.loadCarrefourSyncConfig();
  }

  ngOnDestroy(): void {
    if (this.intervalId !== undefined) {
      clearInterval(this.intervalId);
    }
    this.stopSyncStream();
  }

  toggle(setting: DebugSettingKey): void {
    this.pipeline.debugSettings.update((settings) => ({
      ...settings,
      [setting]: !settings[setting],
    }));
  }

  updateMemoryStats(): void {
    const memory = typeof performance !== 'undefined' ? (performance as any).memory : null;
    if (!memory) return;

    const usedMb = memory.usedJSHeapSize / (1024 * 1024);
    const totalMb = memory.totalJSHeapSize / (1024 * 1024);
    const limitMb = memory.jsHeapSizeLimit / (1024 * 1024);

    if (this.initialHeapMb() === null) {
      this.initialHeapMb.set(usedMb);
    }

    const peak = this.peakHeapMb() ?? 0;
    if (usedMb > peak) {
      this.peakHeapMb.set(usedMb);
    }

    this.currentHeapMb.set(usedMb);
    this.totalHeapMb.set(totalMb);
    this.limitHeapMb.set(limitMb);
  }

  // --- Profiling & Validation Actions ---

  async runProfilingSession(): Promise<void> {
    if (!this.profiler || this.isProfiling()) return;
    this.isProfiling.set(true);
    this.profilingStatus.set('Initializing profiling session...');

    try {
      // 1. Get test frame from current state or create synthetic frame
      let image = this.pipeline.state().fullImage;
      if (!image) {
        if (typeof ImageData !== 'undefined') {
          image = new ImageData(new Uint8ClampedArray(640 * 640 * 4), 640, 640);
        } else {
          image = { width: 640, height: 640, data: new Uint8ClampedArray(640 * 640 * 4) } as any;
        }
      }

      const report = await this.profiler.profilePipeline(image!, undefined, {
        iterations: this.profilingIterations(),
        warmupIterations: 2,
        onProgress: (p) => {
          this.profilingStatus.set(p.status);
        },
      });

      this.profileReport.set(report);
      this.profilingStatus.set(`Session complete: ${report.iterations} iterations in ${report.totalDurationMs} ms`);

      // Auto-validate against baseline if available (performance/memory only; no fabricated OCR metrics)
      if (this.validator && this.activeBaseline()) {
        const valReport = this.validator.validate(null, report, this.activeBaseline()!);
        this.validationReport.set(valReport);
      }
    } catch (err) {
      console.error('Profiling session failed:', err);
      this.profilingStatus.set(`Profiling error: ${String(err)}`);
    } finally {
      this.isProfiling.set(false);
    }
  }

  async runMicroBenchmarks(): Promise<void> {
    if (!this.microbench || this.isRunningMicroBench()) return;
    this.isRunningMicroBench.set(true);

    try {
      const results = await this.microbench.runAllBenchmarks(30);
      this.microBenchResults.set(results);
    } catch (err) {
      console.error('Micro-benchmarks run failed:', err);
    } finally {
      this.isRunningMicroBench.set(false);
    }
  }

  saveAsNewBaseline(): void {
    if (!this.baselineManager || !this.profileReport()) return;
    const rep = this.profileReport()!;
    const newBase = this.baselineManager.createBaselineFromReports(
      null,
      rep,
      'User-saved Profiler Baseline',
      this.activeBaseline() ?? undefined,
    );
    this.baselineManager.saveBaseline(newBase);
    this.activeBaseline.set(newBase);
  }

  exportValidationReport(): void {
    const val = this.validationReport();
    const prof = this.profileReport();
    if (!val && !prof) return;

    const data = {
      exportDate: new Date().toISOString(),
      profilingReport: prof,
      validationReport: val,
    };

    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lensclone-ocr-profiling-report-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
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

  getStageKeys(metrics?: Record<string, any>): string[] {
    return metrics ? Object.keys(metrics) : [];
  }
}
