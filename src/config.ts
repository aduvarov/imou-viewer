import { isAbsolute } from 'node:path';

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

class ConfigError extends Error {}
export { ConfigError };

function invalid(key: string): never {
  throw new ConfigError(`Проверьте ${key} в .env`);
}

function required(key: string): string {
  return process.env[key]?.trim() || invalid(key);
}

function readCameras() {
  let data: unknown;
  try {
    data = JSON.parse(required('CAMERAS'));
  } catch {
    invalid('CAMERAS');
  }
  if (!Array.isArray(data) || data.length === 0) invalid('CAMERAS');
  const cameras = new Map<string, string>();
  for (const item of data as unknown[]) {
    if (!isObject(item)) invalid('CAMERAS');
    const { deviceId, channelId, name } = item;
    if (typeof deviceId !== 'string' || !deviceId.trim() ||
        typeof channelId !== 'string' || !channelId.trim() ||
        typeof name !== 'string' || !name.trim()) invalid('CAMERAS');
    const key = JSON.stringify([deviceId, channelId]);
    if (cameras.has(key)) invalid('CAMERAS (повтор камеры и канала)');
    cameras.set(key, name);
  }
  return cameras;
}

export class Settings {
  readonly host = required('HOST');
  readonly port = Number(required('PORT'));
  readonly snapshotDir = required('SNAPSHOT_DIR');
  readonly cameras = readCameras();
  readonly apiOrigin = required('IMOU_API_ORIGIN');
  readonly appId = required('IMOU_APP_ID');
  readonly appSecret = required('IMOU_APP_SECRET');
  readonly callbackSecret = required('CALLBACK_SECRET');
  readonly callbackAuth = required('IMOU_CALLBACK_AUTH');

  constructor() {
    if (!Number.isInteger(this.port) || this.port < 1 || this.port > 65535) invalid('PORT');
    if (!isAbsolute(this.snapshotDir)) invalid('SNAPSHOT_DIR');
    if (!required('DATABASE_URL').startsWith('file:/')) invalid('DATABASE_URL');
    if (!/^https:\/\/openapi-[a-z0-9-]+\.easy4ip\.com\/?$/.test(this.apiOrigin)) invalid('IMOU_API_ORIGIN');
    if (!/^[a-f0-9]{64}$/.test(this.callbackSecret)) invalid('CALLBACK_SECRET');
    if (!['on', 'off'].includes(this.callbackAuth)) invalid('IMOU_CALLBACK_AUTH');
  }
}
