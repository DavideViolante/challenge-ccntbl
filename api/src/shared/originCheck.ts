import type { NextFunction, Request, Response } from 'express';
import { forbidden } from './errors';

function sameHost(origin: string, host = '') {
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence in depth on top of SameSite=Lax: browsers always send Origin on cross-site
 * state-changing requests, so an Origin that is not the host the request was sent to is rejected
 * (nginx forwards Host, so localhost and 127.0.0.1 both work). Requests without Origin (curl, tests) pass.
 */
export function originCheck(req: Request, _res: Response, next: NextFunction) {
  const origin = req.headers.origin;
  if (!SAFE_METHODS.has(req.method) && origin && !sameHost(origin, req.headers.host)) {
    throw forbidden('bad_origin', 'Cross-origin request rejected');
  }
  next();
}
