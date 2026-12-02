# Backend Service Module

The `PriceApiService` connects the client-side OCR and price observation pipeline with the ASP.NET Core PostGIS spatial backend.

## Primary Files
- [price-api.service.ts](file:///C:/Users/Viajera/.gemini/antigravity/worktrees/LensClone-Frontend/admin_desktop_debugging_auth/src/app/services/backend/price-api.service.ts) - Angular `@Injectable()` managing REST API communication, spatial queries, price comparison requests, and authenticated submissions.
- [price-api.service.spec.ts](file:///C:/Users/Viajera/.gemini/antigravity/worktrees/LensClone-Frontend/admin_desktop_debugging_auth/src/app/services/backend/price-api.service.spec.ts) - Unit tests verifying guest comparison allowances, submission restrictions, and `401`/`403` handling.

## Endpoints & Permissions
- **Compare Price (`POST /api/v1/prices/compare`)**: Open to **both guests and authenticated users**. Queries regional prices within user-configured radius and time window to calculate real-time statistical ratings (Below Average, Average, Above Average).
- **Submit Price (`POST /api/v1/prices/submit`)**: Restricted to **authenticated users signed in with Google** (Bearer ID token attached by `authInterceptor`). Unauthenticated/guest submissions are blocked at the client service boundary, and HTTP `401`/`403` responses are not queued for offline sync.
- **Sync Carrefour (`GET/PUT /api/v1/stores/sync/carrefour/config`, `POST /api/v1/stores/sync/carrefour`, `GET /api/v1/stores/sync/carrefour/{jobId}`, & `GET /api/v1/stores/sync/carrefour/{jobId}/stream`)**: Restricted to **admin users** (`AuthService.isAdmin()` on the client, `AdminOnly` policy on the backend). `getCarrefourSyncConfig()` / `saveCarrefourSyncConfig()` load and persist the admin-editable target items list, selected Argentine province (`ARGENTINA_PROVINCES`), per-item limit, and optional categories. `syncCarrefour(options?)` triggers regionalized VTEX item sync for the selected province, returning `mode: 'queued'` (`202 Accepted` with `jobId` in AWS async Lambda mode) or `mode: 'completed'` (`200 OK` locally). `streamCarrefourSyncJob(jobId)` consumes Server-Sent Events (SSE) via `fetch()` + `ReadableStream` (attaching the Google OIDC Bearer token) so updates are pushed only when stage/progress/ETA changes, automatically reconnecting with `Last-Event-ID` across Lambda stream windows. `getCarrefourSyncJob(jobId)` remains available for one-shot status reads.

## Offline Resilience
Failed submissions while offline are enqueued into IndexedDB (`offline_queue`) and synced automatically when the device regains network connectivity.
