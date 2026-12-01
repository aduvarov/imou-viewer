import { Injectable } from '@nestjs/common';
import { access, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Settings } from './config';

const frankfurtHosts = [
  'imou-fk3-ali-online-paas-private-picture.oss-eu-central-1.aliyuncs.com',
  'imou-fk-tx-online-paas-private-picture-1304481834.cos.eu-frankfurt.myqcloud.com',
  'imou-fk-ali-online-paas-iot-private-picture.eu-central-1.oss.aliyuncs.com',
];
const sizeLimit = 16 * 1024 * 1024;

export class ImageError extends Error {}

function extension(bytes: Buffer): string {
  if (bytes.toString('ascii', 0, 4) === 'DHAV') return 'dhav';
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  throw new ImageError('unsupported-image');
}

@Injectable()
export class ImageStorage {
  private readonly hosts = new Set([
    ...frankfurtHosts,
    ...(process.env.IMOU_IMAGE_HOSTS ?? '').split(',').map(host => host.trim().toLowerCase()),
  ]);

  constructor(private readonly settings: Settings) {}

  async save(id: number, link: string): Promise<string> {
    for (const suffix of ['jpg', 'png', 'webp', 'dhav']) {
      const file = `${id}.${suffix}`;
      try {
        await access(join(this.settings.snapshotDir, file));
        return file;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }

    const bytes = await this.download(link);
    const file = `${id}.${extension(bytes)}`;
    const temp = join(this.settings.snapshotDir, `${id}.part`);
    try {
      await writeFile(temp, bytes, { mode: 0o600 });
      await rename(temp, join(this.settings.snapshotDir, file));
    } finally {
      await rm(temp, { force: true });
    }
    return file;
  }

  private async download(link: string): Promise<Buffer> {
    let url = new URL(link);
    const signal = AbortSignal.timeout(10000);
    for (let redirects = 0; redirects <= 3; redirects++) {
      if (url.protocol !== 'https:' || url.port || url.username || url.password || !this.hosts.has(url.hostname)) {
        throw new ImageError('image-host-not-allowed');
      }
      const response = await fetch(url, { redirect: 'manual', signal });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location) throw new ImageError('missing-image-redirect');
        url = new URL(location, url);
        continue;
      }
      if (!response.ok || !response.body || Number(response.headers.get('content-length')) > sizeLimit) {
        await response.body?.cancel();
        throw new ImageError(!response.ok ? `image-http-${response.status}` : 'image-too-large-or-empty');
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > sizeLimit) throw new ImageError('image-too-large');
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks, size);
    }
    throw new ImageError('too-many-image-redirects');
  }
}
