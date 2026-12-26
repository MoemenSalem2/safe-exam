import { Request, Response, NextFunction } from 'express';

export function redactRequestUrl(originalUrl: string): string {
  const qIndex = originalUrl.indexOf('?');
  if (qIndex === -1) {
    return originalUrl;
  }
  const pathPart = originalUrl.slice(0, qIndex);
  const queryPart = originalUrl.slice(qIndex + 1);
  if (!queryPart) {
    return pathPart;
  }
  const params = new URLSearchParams(queryPart);
  let redacted = false;
  for (const key of Array.from(params.keys())) {
    if (/token|secret|password|key|code|sig/i.test(key)) {
      params.set(key, '[REDACTED]');
      redacted = true;
    }
  }
  return redacted ? `${pathPart}?${params.toString()}` : pathPart;
}

export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now();
  const { method, originalUrl } = req;

  res.on('finish', () => {
    const duration = Date.now() - start;
    const { statusCode } = res;
    const safeUrl = redactRequestUrl(originalUrl);

    // eslint-disable-next-line no-console
    console.log(`[${new Date().toISOString()}] ${method} ${safeUrl} ${statusCode} - ${duration}ms`);
  });

  next();
}
