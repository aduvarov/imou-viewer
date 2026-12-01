import { Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Settings } from './config';
import { Database } from './database';
import { GalleryDecoder } from './gallery-decoder';

const maxSize = 16 * 1024 * 1024;
const jpegHeader = Buffer.from([0xff, 0xd8, 0xff]);

@Injectable()
export class SnapshotJpeg {
  private readonly conversions = new Map<number, Promise<string>>();

  constructor(
    private readonly settings: Settings,
    private readonly db: Database,
    private readonly decoder: GalleryDecoder,
  ) {}

  ensure(id: number): Promise<string> {
    const existing = this.conversions.get(id);
    if (existing) return existing;
    const conversion = this.convert(id).finally(() => this.conversions.delete(id));
    this.conversions.set(id, conversion);
    return conversion;
  }

  private async convert(id: number): Promise<string> {
    const encrypted = `${id}.dhav`;
    const jpeg = `${id}.jpg`;
    const from = join(this.settings.snapshotDir, encrypted);
    const to = join(this.settings.snapshotDir, jpeg);
    const row = await this.db.snapshot.findUnique({
      where: { id },
      select: { status: true, fileName: true, alarm: { select: { deviceId: true } } },
    });
    if (row?.status !== 'saved' || (row.fileName !== encrypted && row.fileName !== jpeg)) {
      throw new NotFoundException();
    }

    if (!await this.hasJpeg(to)) {
      const original = await open(from, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      });
      if (original) {
        let bytes: Buffer;
        try {
          const stat = await original.stat();
          if (!stat.isFile() || stat.size > maxSize) throw new NotFoundException();
          bytes = await original.readFile();
        } finally {
          await original.close();
        }
        await this.writeJpeg(to, await this.decoder.decode(bytes, row.alarm.deviceId));
      } else if (!await this.hasJpeg(to)) {
        throw new NotFoundException();
      }
    }

    const updated = await this.db.snapshot.updateMany({
      where: { id, status: 'saved', fileName: encrypted },
      data: { fileName: jpeg },
    });
    if (!updated.count && !await this.db.snapshot.count({ where: { id, status: 'saved', fileName: jpeg } })) {
      throw new NotFoundException();
    }

    // The JPEG is durable and SQLite now points to it. A retry can finish an interrupted unlink.
    await rm(from, { force: true }).catch(() => console.warn('Исходный кадр Imou не удалось удалить после записи JPEG'));
    return jpeg;
  }

  private async hasJpeg(path: string): Promise<boolean> {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    if (!file) return false;

    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size < jpegHeader.length || stat.size > maxSize) {
        throw new ServiceUnavailableException('Сохранённый JPEG повреждён');
      }
      const header = Buffer.alloc(jpegHeader.length);
      const { bytesRead } = await file.read(header, 0, header.length, 0);
      if (bytesRead !== header.length || !header.equals(jpegHeader)) {
        throw new ServiceUnavailableException('Сохранённый JPEG повреждён');
      }
      return true;
    } finally {
      await file.close();
    }
  }

  private async writeJpeg(path: string, bytes: Buffer) {
    const temp = `${path}.${randomUUID()}.part`;
    try {
      const file = await open(temp, 'wx', 0o600);
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temp, path);
      const directory = await open(this.settings.snapshotDir, constants.O_RDONLY | constants.O_DIRECTORY);
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } finally {
      await rm(temp, { force: true });
    }
  }
}
