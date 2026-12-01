import { UnauthorizedException } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { isObject, Settings } from './config';

export function equalSecret(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function authenticatedPayload(body: Record<string, unknown>, settings: Settings) {
  if (settings.callbackAuth === 'off' && !('system' in body)) return body;
  const { system, params } = body;
  if (!isObject(system) || !isObject(params)) throw new UnauthorizedException();

  const { appId, sign, nonce, time } = system;
  if (appId !== settings.appId || typeof sign !== 'string' ||
      typeof nonce !== 'string' || !nonce || typeof time !== 'number' ||
      !Number.isInteger(time) || Math.abs(Date.now() / 1000 - time) > 300) {
    throw new UnauthorizedException();
  }
  const password = createHash('sha256').update(settings.appSecret).digest('hex');
  const source = `time:${time},nonce:${nonce},appSecret:${settings.appSecret}`;
  const expected = createHmac('sha256', password).update(source).digest('base64');
  if (!equalSecret(sign, expected)) throw new UnauthorizedException();
  return params;
}
