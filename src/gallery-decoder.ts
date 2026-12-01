import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { ConfigError, isObject } from './config';

@Injectable()
export class GalleryDecoder {
  private readonly directory = process.env.IMOU_DECODER_DIR?.trim();
  private readonly keys = new Map<string, string>();
  private queue = Promise.resolve();
  private waiting = 0;

  constructor() {
    if (this.directory && !isAbsolute(this.directory)) throw new ConfigError('Проверьте IMOU_DECODER_DIR в .env');
    try {
      const keys: unknown = JSON.parse(process.env.IMOU_IMAGE_KEYS?.trim() || '{}');
      if (!isObject(keys)) throw new Error();
      for (const [deviceId, key] of Object.entries(keys)) {
        if (typeof key !== 'string' || !key.trim() || key.length > 128) throw new Error();
        this.keys.set(deviceId, key);
      }
    } catch {
      throw new ConfigError('Проверьте IMOU_IMAGE_KEYS в .env');
    }
  }

  get available() { return Boolean(this.directory); }

  async decode(bytes: Buffer, deviceId: string): Promise<Buffer> {
    if (!this.directory || this.waiting >= 32) throw new ServiceUnavailableException('Кадр пока недоступен');
    const directory = this.directory;
    this.waiting++;
    const result = this.queue.then(() => this.decodeFile(directory, bytes, deviceId));
    this.queue = result.then(() => {}, () => {});
    try {
      return await result;
    } finally {
      this.waiting--;
    }
  }

  private decodeFile(directory: string, bytes: Buffer, deviceId: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const child = execFile('/usr/bin/python3', ['-I', '-B', join(__dirname, '../scripts/decode-imou-image.py'), directory], {
        timeout: 4500,
        maxBuffer: 16 * 1024 * 1024,
        encoding: 'buffer',
        env: { LANG: 'C.UTF-8' },
      }, (error, jpeg) => {
        if (error || !jpeg.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
          reject(new ServiceUnavailableException('Не удалось открыть тревожный кадр Imou'));
          return;
        }
        resolve(jpeg);
      });
      child.stdin?.on('error', () => {});
      child.stdin?.write(JSON.stringify({ deviceId, key: this.keys.get(deviceId) ?? deviceId }) + '\n');
      child.stdin?.end(bytes);
    });
  }
}
