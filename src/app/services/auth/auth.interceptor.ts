import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { AuthService } from './auth.service';
import { SettingsService } from '../settings/settings.service';

function resolveOrigin(url: string): string | null {
  try {
    const fallbackBase =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://localhost';
    return new URL(url, fallbackBase).origin;
  } catch {
    return null;
  }
}

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const settings = inject(SettingsService);
  const auth = inject(AuthService);

  const reqOrigin = resolveOrigin(req.url);
  const backendOrigin = resolveOrigin(settings.backendApiUrl());
  const isBackendRequest = reqOrigin !== null && backendOrigin !== null && reqOrigin === backendOrigin;

  if (!isBackendRequest) {
    return next(req);
  }

  const token = auth.getIdToken();
  const correlationId =
    req.headers.get('X-Correlation-Id') ??
    (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `corr-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`);

  const headers: Record<string, string> = { 'X-Correlation-Id': correlationId };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const outgoingReq = req.clone({ setHeaders: headers });

  return next(outgoingReq).pipe(
    catchError((error: unknown) => {
      if (error instanceof HttpErrorResponse) {
        if (token && error.status === 401) {
          auth.signOut();
        } else if (error.status === 403 && typeof auth.recordForbiddenAccess === 'function') {
          auth.recordForbiddenAccess();
        }
      }
      return throwError(() => error);
    }),
  );
};
