import { Component, OnInit, OnDestroy, signal, Optional, inject } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { LensComponent } from '../lens/lens.component';
import { AuthService } from '../../services/auth/auth.service';
import {
  CarrefourSyncOptionsPayload,
  CarrefourSyncResult,
  PriceApiService,
} from '../../services/backend/price-api.service';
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
  readonly syncCenterLatitude = signal<number>(-34.498361);
  readonly syncCenterLongitude = signal<number>(-58.497528);
  readonly syncRadiusKm = signal<number>(50);
  readonly syncMaxItems = signal<number>(100);
  readonly syncMeat = signal<boolean>(true);
  readonly syncProduce = signal<boolean>(true);
  readonly carrefourSyncing = signal<boolean>(false);
  readonly carrefourSyncStatus = signal<'Queued' | 'Running' | null>(null);
  readonly carrefourSyncResult = signal<CarrefourSyncResult | null>(null);
  readonly carrefourSyncError = signal<string | null>(null);

  private readonly priceApi = inject(PriceApiService, { optional: true });
  private intervalId?: number;
  private syncPollTimerId?: ReturnType<typeof setInterval>;
  private readonly syncPollIntervalMs = 3000;
  private readonly maxSyncPolls = 50;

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
  }

  ngOnDestroy(): void {
    if (this.intervalId !== undefined) {
      clearInterval(this.intervalId);
    }
    this.stopSyncPolling();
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

  hasSelectedSyncCategory(): boolean {
    return this.syncMeat() || this.syncProduce();
  }

  async triggerCarrefourSync(): Promise<void> {
    if (
      !this.authService.isAdmin() ||
      !this.priceApi ||
      this.carrefourSyncing() ||
      !this.hasSelectedSyncCategory()
    ) {
      return;
    }

    const targetCategories: string[] = [];
    if (this.syncMeat()) targetCategories.push('carnes-y-pescados');
    if (this.syncProduce()) targetCategories.push('frutas-y-verduras');

    const options: CarrefourSyncOptionsPayload = {
      centerLatitude: this.syncCenterLatitude(),
      centerLongitude: this.syncCenterLongitude(),
      radiusKm: this.syncRadiusKm(),
      maxItemsPerCategory: this.syncMaxItems(),
      targetCategories,
    };

    this.stopSyncPolling();
    this.carrefourSyncing.set(true);
    this.carrefourSyncStatus.set(null);
    this.carrefourSyncResult.set(null);
    this.carrefourSyncError.set(null);

    try {
      const response = await firstValueFrom(this.priceApi.syncCarrefour(options));
      if (response.mode === 'completed') {
        this.carrefourSyncResult.set(response.result);
        this.carrefourSyncing.set(false);
        return;
      }

      this.carrefourSyncStatus.set('Queued');
      this.startSyncPolling(response.jobId);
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

  private startSyncPolling(jobId: string): void {
    let attempts = 0;
    const poll = async (): Promise<void> => {
      if (!this.priceApi) {
        this.stopSyncPolling();
        this.carrefourSyncing.set(false);
        return;
      }

      attempts++;
      try {
        const job = await firstValueFrom(this.priceApi.getCarrefourSyncJob(jobId));
        if (job.status === 'Completed') {
          this.carrefourSyncResult.set({
            storesDiscovered: job.storesDiscovered,
            storesSynced: job.storesSynced,
            productsUpserted: job.productsUpserted,
            observationsCreated: job.observationsCreated,
            errors: job.errors ?? [],
            duration: job.duration ?? '',
          });
          this.carrefourSyncStatus.set(null);
          this.stopSyncPolling();
          this.carrefourSyncing.set(false);
          return;
        }

        if (job.status === 'Failed') {
          this.carrefourSyncError.set(
            job.errorMessage || this.i18n.t('debug.carrefourSync.errorGeneric'),
          );
          this.carrefourSyncStatus.set(null);
          this.stopSyncPolling();
          this.carrefourSyncing.set(false);
          return;
        }

        this.carrefourSyncStatus.set(job.status === 'Running' ? 'Running' : 'Queued');
      } catch (err: unknown) {
        const message =
          err instanceof HttpErrorResponse
            ? this.i18n.t('debug.carrefourSync.errorHttp', {
                status: err.status || 'network',
              })
            : this.i18n.t('debug.carrefourSync.errorGeneric');
        this.carrefourSyncError.set(message);
        this.carrefourSyncStatus.set(null);
        this.stopSyncPolling();
        this.carrefourSyncing.set(false);
        return;
      }

      if (attempts >= this.maxSyncPolls) {
        this.carrefourSyncError.set(this.i18n.t('debug.carrefourSync.pollTimeout'));
        this.carrefourSyncStatus.set(null);
        this.stopSyncPolling();
        this.carrefourSyncing.set(false);
      }
    };

    this.syncPollTimerId = setInterval(() => {
      void poll();
    }, this.syncPollIntervalMs);
  }

  private stopSyncPolling(): void {
    if (this.syncPollTimerId !== undefined) {
      clearInterval(this.syncPollTimerId);
      this.syncPollTimerId = undefined;
    }
  }

  getStageKeys(metrics?: Record<string, any>): string[] {
    return metrics ? Object.keys(metrics) : [];
  }
}
