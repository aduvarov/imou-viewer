import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { setTimeout as delay } from 'node:timers/promises';
import { Database } from './database';
import { ImageError, ImageStorage } from './image-storage';
import { ImouClient, ImouError } from './imou-client';
import { SnapshotJpeg } from './snapshot-jpeg';

const captureGraceMs = 2500;
const captureIntervalMs = 1000;
const alarmSelect = { deviceId: true, channelId: true, captureLeader: true } as const;
type Job = Prisma.SnapshotGetPayload<{ include: { alarm: { select: typeof alarmSelect } } }>;

@Injectable()
export class SnapshotWorker implements OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private scan?: Promise<void>;
  private readonly running = new Map<number, Promise<void>>();
  private readonly startingCaptures = new Set<string>();
  private readonly lastCapture = new Map<string, number>();
  private stopping = false;

  constructor(
    private readonly db: Database,
    private readonly imou: ImouClient,
    private readonly storage: ImageStorage,
    private readonly jpeg: SnapshotJpeg,
  ) {}

  start() {
    this.timer = setInterval(() => {
      if (!this.scan && !this.stopping) {
        this.scan = this.poll().catch(() => console.error('Сбой чтения заданий на кадры'))
          .finally(() => { this.scan = undefined; });
      }
    }, 200);
    this.timer.unref();
  }

  async onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
    await this.scan;
    await Promise.all(this.running.values());
  }

  private async poll() {
    const dueAt = { lte: new Date() };
    const pending = {
      status: 'pending' as const,
      dueAt,
      id: { notIn: [...this.running.keys()] },
    };
    if (this.stopping || this.running.size >= 12) return;
    const include = { alarm: { select: alarmSelect } };
    const options = { include, orderBy: [{ dueAt: 'asc' as const }, { id: 'asc' as const }], take: 6 };
    const [captures, downloads] = await Promise.all([
      this.db.snapshot.findMany({ ...options, where: {
        ...pending, source: 'current', url: null,
        OR: [
          { alarm: { captureLeader: true } },
          { requestedAt: { not: null } },
          { dueAt: { lt: new Date(Date.now() - captureGraceMs) } },
        ],
      } }),
      this.db.snapshot.findMany({ ...options, where: { ...pending, url: { not: null } } }),
    ]);
    for (const job of [...captures, ...downloads]) {
      if (this.stopping || this.running.size >= 12) break;
      if (job.source === 'current' && !job.url && !job.requestedAt) {
        const last = this.lastCapture.get(this.channelKey(job)) ?? 0;
        if (this.startingCaptures.has(this.channelKey(job)) || Date.now() < last + captureIntervalMs) continue;
      }
      this.running.set(job.id, this.process(job)
        .catch(() => console.error('Сбой обновления состояния кадра в SQLite'))
        .finally(() => this.running.delete(job.id)));
    }
  }

  private channelKey({ alarm }: Job) {
    return JSON.stringify([alarm.deviceId, alarm.channelId]);
  }

  private async process(job: Job) {
    let url = job.url;
    let phase = url ? 'download' : 'capture';
    try {
      if (!url) {
        if (job.requestedAt) {
          await this.finish(job, 'skipped', 'capture-interrupted');
          return;
        }
        if (Date.now() > job.dueAt.getTime() + captureGraceMs) {
          await this.finish(job, 'skipped', job.alarm.captureLeader ? 'capture-window-expired' : 'grouped-alarm');
          return;
        }
        const token = await this.imou.accessToken();
        const now = Date.now();
        if (this.stopping) return;
        if (now > job.dueAt.getTime() + captureGraceMs) {
          await this.finish(job, 'skipped', 'capture-window-expired');
          return;
        }
        const key = this.channelKey(job);
        if (this.startingCaptures.has(key) || now < (this.lastCapture.get(key) ?? 0) + captureIntervalMs) return;
        this.startingCaptures.add(key);
        let capture: Promise<string>;
        try {
          const claimed = await this.db.snapshot.updateMany({
            where: { id: job.id, status: 'pending', requestedAt: null, alarm: { captureLeader: true } },
            data: { requestedAt: new Date(now) },
          });
          if (!claimed.count) return;
          this.lastCapture.set(key, Date.now());
          capture = this.imou.capture(token, job.alarm.deviceId, job.alarm.channelId);
        } finally {
          this.startingCaptures.delete(key);
        }
        url = await capture;
        await this.db.snapshot.update({ where: { id: job.id }, data: { url } });
      }
      phase = 'download';
      const fileName = await this.saveImage(job, url);
      await this.db.snapshot.update({
        where: { id: job.id },
        data: { status: 'saved', fileName, url: null },
      });
      if (fileName.endsWith('.dhav')) {
        await this.jpeg.ensure(job.id).catch(() => console.warn('Оригинал Imou сохранён. JPEG пока недоступен.'));
      }
    } catch (error) {
      // Ошибку записи в БД оставляем для повторной обработки из сохранённого состояния.
      if (error instanceof Prisma.PrismaClientKnownRequestError ||
          error instanceof Prisma.PrismaClientUnknownRequestError) throw error;
      const reason = error instanceof ImouError ? error.code
        : error instanceof ImageError ? error.message : `${phase}-failed`;
      await this.finish(job, 'failed', reason);
    }
  }

  private async saveImage(job: Job, url: string): Promise<string> {
    // Ссылка на текущий кадр может появиться до того, как файл станет доступен в хранилище.
    const retryDelays = job.source === 'current' ? [500, 1000, 2000] : [];
    for (const waitMs of retryDelays) {
      try {
        return await this.storage.save(job.id, url);
      } catch (error) {
        if (!(error instanceof ImageError) || error.message !== 'image-http-404' || this.stopping) throw error;
      }
      await delay(waitMs);
    }
    return this.storage.save(job.id, url);
  }

  private async finish(job: Job, status: 'skipped' | 'failed', failure: string) {
    await this.db.snapshot.update({ where: { id: job.id }, data: { status, failure, url: null } });
    if (status === 'failed') console.warn(`Кадр Imou ${job.source} не сохранён (${failure})`);
  }
}
