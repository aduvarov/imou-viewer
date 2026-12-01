import { UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { isObject, Settings } from './config';
import { imouSign } from './imou-signature';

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
  if (!equalSecret(sign, imouSign(settings.appSecret, time, nonce))) throw new UnauthorizedException();
  return params;
}
