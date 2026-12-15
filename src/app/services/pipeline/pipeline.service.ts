import { Injectable, Optional, computed, signal } from '@angular/core';
import { PipelineStage, PipelineState } from './pipeline-state';
import { DEFAULT_PIPELINE_CONFIG, PipelineConfig } from './pipeline-config.types';
import { DebugSettings } from '../../features/debug/debug-settings';

import { DetectorCropperService } from '../text-detection/cropper/cropper.service';
import { DetectorFilterService } from '../text-detection/detector/detector-filter.service';
import { RecognitionService } from '../text-detection/recognition/recognition.service';
import { DetectorService } from '../text-detection/detector/detector.service';
import { TrackerService } from '../text-detection/tracking/tracker.service';
import {
  DictionaryMatcherService,
  DictionaryPayload,
} from '../text-detection/dictionary/dictionary-matcher.service';
import { DictionarySyncService } from '../text-detection/dictionary/dictionary-sync.service';
import { LineGroupingService } from '../text-detection/line-grouping/line-grouping.service';
import { OfferExtractorService } from '../text-detection/offer-extraction/offer-extractor.service';
import { LocationService } from '../location/location.service';

import { Detection, GroupedTextLine } from '../text-detection/types';
import { hasAllThreeProperties } from '../text-detection/detection-helper/detection-helpers';

@Injectable({
  providedIn: 'root',
})
export class PipelineService {
  readonly debugSettings = signal<DebugSettings>({
    croppedRegions: true,
    boundingBoxes: true,
    recognizedText: true,
    canonicalText: true,
    lineGrouping: true,
  });

  private readonly _state = signal<PipelineState>({
    fullImage: undefined,
    detections: [],
    offers: [],
    processingTimeMs: 0,
    config: DEFAULT_PIPELINE_CONFIG,
  });

  readonly state = this._state.asReadonly();

  readonly detections = computed(() => this._state().detections);
  readonly offers = computed(() => this._state().offers ?? []);
  readonly processingTimeMs = computed(() => this._state().processingTimeMs);
  readonly fps = computed(() => (this.processingTimeMs() > 0 ? 1000 / this.processingTimeMs() : 0));
  readonly stageMetrics = computed(() => this._state().stageMetrics);
  readonly cropsCount = computed(() => this.detections().filter((d) => !!d.crop).length);
  readonly hasDetections = computed(() => this.detections().length > 0);

  readonly groupedLines = computed<GroupedTextLine[]>(() => {
    const dets = this.detections();
    const offers = this.offers();
    const coords = this.locationService?.coordinates() || undefined;
    const result: GroupedTextLine[] = [];
    const processedDetections = new Set<Detection>();

    // 1. Single-line horizontal groupings
    const groupsMap = new Map<number, Detection[]>();
    for (const d of dets) {
      if (d.line && d.line.id !== undefined && d.line.id !== null) {
        if (!groupsMap.has(d.line.id)) {
          groupsMap.set(d.line.id, []);
        }
        groupsMap.get(d.line.id)!.push(d);
      }
    }

    for (const [lineId, lineDetections] of groupsMap.entries()) {
      if (hasAllThreeProperties(lineDetections)) {
        const sorted = [...lineDetections].sort((a, b) => a.boundingBox.x - b.boundingBox.x);
        const combinedText = sorted
          .map((d) => {
            if (d.canonicalText && d.quantity && d.price) {
              return `${d.canonicalText} ${d.quantity.quantity}KG ${d.price}`;
            }
            return d.canonicalText || d.rawText || d.price || '';
          })
          .filter((t) => t.length > 0)
          .join(' ');

        const minX = Math.min(...sorted.map((d) => d.boundingBox.x));
        const minY = Math.min(...sorted.map((d) => d.boundingBox.y));
        const maxX = Math.max(...sorted.map((d) => d.boundingBox.x + d.boundingBox.width));
        const maxY = Math.max(...sorted.map((d) => d.boundingBox.y + d.boundingBox.height));
        const avgScore =
          sorted.reduce((sum, d) => sum + (d.boundingBoxScore || 0.9), 0) / sorted.length;
        const score = Number((sorted[0].line?.score || avgScore).toFixed(2));

        sorted.forEach((d) => processedDetections.add(d));

        result.push({
          lineId,
          score,
          combinedText,
          boundingBox: {
            x: minX,
            y: minY,
            width: maxX - minX,
            height: maxY - minY,
          },
          detections: sorted,
          coordinates: coords,
        });
      }
    }

    // 2. Multi-line offer compositions (e.g. PERA on Line A + 1K6$1500 on Line B)
    let nextOfferLineId = result.length > 0 ? Math.max(...result.map((r) => r.lineId)) + 1 : 0;
    for (const offer of offers) {
      if (offer.product && offer.price) {
        const offerDets = offer.detections || [];
        const hasUnprocessed = offerDets.some((d) => !processedDetections.has(d));

        if (hasUnprocessed) {
          const qtyStr = offer.quantity ? `${offer.quantity.quantity}KG` : '';
          const combinedText = `${offer.product} ${qtyStr} ${offer.price}`.replace(/\s+/g, ' ').trim();

          result.push({
            lineId: nextOfferLineId++,
            score: offer.confidence || 0.9,
            combinedText,
            boundingBox: offer.boundingBox,
            detections: offerDets,
            coordinates: offer.coordinates || coords,
          });

          offerDets.forEach((d) => processedDetections.add(d));
        }
      }
    }

    return result.sort((a, b) => a.lineId - b.lineId);
  });


  private readonly stages: PipelineStage[];
  private worker?: Worker;
  private isWorkerInitialized = false;
  private pendingRequests = new Map<
    string,
    { resolve: (value: any) => void; reject: (reason: any) => void }
  >();
  private messageCounter = 0;

  constructor(
    private readonly detector: DetectorService,
    private readonly detectorFilter: DetectorFilterService,
    private readonly tracker: TrackerService,
    private readonly cropper: DetectorCropperService,
    private readonly recognizer: RecognitionService,
    private readonly dictionary: DictionaryMatcherService,
    private readonly lineGroupingService: LineGroupingService,
    private readonly offerExtractorService: OfferExtractorService,
    @Optional() private readonly locationService?: LocationService,
    @Optional() private readonly dictionarySync?: DictionarySyncService,
  ) {
    this.stages = [
      detector,
      detectorFilter,
      tracker,
      cropper,
      recognizer,
      dictionary,
      lineGroupingService,
      offerExtractorService,
    ];
  }

  async initialize(): Promise<void> {
    this.locationService?.startTracking();

    let dictionaryPayload: DictionaryPayload | undefined;
    if (this.dictionarySync) {
      dictionaryPayload = await this.dictionarySync.loadAll();
    }

    if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./pipeline.worker', import.meta.url), {
          type: 'module',
        });
        this.setupWorkerListeners();

        const requestId = this.generateRequestId();
        const initPromise = new Promise<void>((resolve, reject) => {
          this.pendingRequests.set(requestId, { resolve, reject });
        });

        this.worker.postMessage({ type: 'INITIALIZE', id: requestId });
        await initPromise;
        this.isWorkerInitialized = true;
        if (dictionaryPayload) {
          this.worker.postMessage({ type: 'SET_DICTIONARY', payload: dictionaryPayload });
        }
        return;
      } catch (err) {
        console.warn('Failed to initialize Web Worker pipeline. Falling back to main thread execution.', err);
        this.worker = undefined;
        this.isWorkerInitialized = false;
      }
    }

    // Main thread fallback (e.g. Node/Vitest test environment or unsupported Worker)
    for (const stage of this.stages) {
      await stage.initialize?.();
    }
  }

  updateWorkerDictionaries(payload: Partial<DictionaryPayload>): void {
    this.dictionary.setDictionaries(payload);
    if (this.worker && this.isWorkerInitialized) {
      this.worker.postMessage({ type: 'SET_DICTIONARY', payload });
    }
  }

  async execute(image: ImageData, config?: PipelineConfig): Promise<void> {
    const coordinates = this.locationService?.coordinates() || undefined;

    if (this.worker && this.isWorkerInitialized) {
      const requestId = this.generateRequestId();
      const execPromise = new Promise<{
        detections: any[];
        offers?: any[];
        processingTimeMs: number;
        stageMetrics?: Record<string, number>;
        config?: PipelineConfig;
      }>((resolve, reject) => {
        this.pendingRequests.set(requestId, { resolve, reject });
      });

      // Clone image data buffer for transfer to worker while preserving original object reference if needed
      const buffer = image.data.buffer.slice(0);
      const payload = {
        imageData: {
          width: image.width,
          height: image.height,
          data: buffer,
        },
        config: config ?? this.state().config ?? DEFAULT_PIPELINE_CONFIG,
        coordinates,
      };

      try {
        this.worker.postMessage({ type: 'EXECUTE', id: requestId, payload }, [buffer]);

        const result = await execPromise;

        const processedDetections = (result.detections || []).map((det: any) => {
          if (det.crop && !(det.crop instanceof ImageData)) {
            const cropBuf =
              det.crop.data instanceof Uint8ClampedArray
                ? det.crop.data
                : new Uint8ClampedArray(det.crop.data);
            det.crop = new ImageData(cropBuf, det.crop.width, det.crop.height);
          }
          return det;
        });

        this._state.set({
          fullImage: image,
          detections: processedDetections,
          offers: result.offers || [],
          coordinates,
          processingTimeMs: result.processingTimeMs,
          stageMetrics: result.stageMetrics,
          config: result.config ?? this.state().config,
        });
      } catch (err) {
        console.error('Pipeline worker execution failed:', err);
        this._state.set({
          fullImage: image,
          detections: [],
          processingTimeMs: 0,
          config: config ?? this.state().config,
        });
      }
      return;
    }

    // Fallback: synchronous/sequential execution on main thread
    const stageMetrics: Record<string, number> = {};
    const startTime = performance.now();

    const currentState: PipelineState = {
      fullImage: image,
      detections: [],
      coordinates,
      processingTimeMs: 0,
      config: config ?? this.state().config,
    };

    try {
      for (const stage of this.stages) {
        const stageName = stage.name || stage.constructor.name;
        const stageStart = performance.now();
        await stage.execute(currentState);
        stageMetrics[stageName] = performance.now() - stageStart;
      }
      const totalTimeMs = performance.now() - startTime;

      this._state.set({
        ...currentState,
        processingTimeMs: totalTimeMs,
        stageMetrics,
      });
    } catch (err) {
      console.error('Main thread pipeline execution failed:', err);
      this._state.set({
        fullImage: image,
        detections: [],
        processingTimeMs: 0,
        stageMetrics: {},
      });
    }
  }

  private setupWorkerListeners(): void {
    if (!this.worker) return;

    this.worker.onmessage = (event: MessageEvent) => {
      const { type, id, state, error } = event.data;
      const pending = this.pendingRequests.get(id);

      if (!pending) return;

      this.pendingRequests.delete(id);

      if (type === 'INITIALIZED') {
        pending.resolve(undefined);
      } else if (type === 'RESULT') {
        pending.resolve(state);
      } else if (type === 'ERROR') {
        pending.reject(new Error(error));
      }
    };

    this.worker.onerror = (event: ErrorEvent) => {
      console.error('Pipeline worker error:', event.message);
      for (const [id, pending] of this.pendingRequests.entries()) {
        pending.reject(new Error(event.message));
      }
      this.pendingRequests.clear();
    };
  }

  private generateRequestId(): string {
    return `req_${++this.messageCounter}_${Date.now()}`;
  }
}
