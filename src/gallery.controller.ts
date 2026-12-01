import { BadRequestException, Controller, Get, Header, NotFoundException, Param, Query, StreamableFile } from '@nestjs/common';
import { Prisma, SnapshotSource } from '@prisma/client';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { alarmKind } from './alarm-grouping';
import { Settings } from './config';
import { Database } from './database';
import { GalleryDecoder } from './gallery-decoder';
import { galleryFilters, kindFilter, positiveId } from './gallery-query';
import { Card, eventPage, feedPage } from './gallery-view';

const pageSize = 24;
const csp = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const frameSelect = { id: true, source: true, status: true, fileName: true, dueAt: true, requestedAt: true } as const;
const alarmSelect = {
  id: true, groupAnchorId: true, deviceId: true, channelId: true, msgType: true, labelType: true, occurredAt: true, captureLeader: true,
  snapshots: { select: frameSelect },
} as const;
const groupSelect = { ...alarmSelect, groupMembers: { select: alarmSelect } } as const;
type Group = Prisma.AlarmGetPayload<{ select: typeof groupSelect }>;

const sourceNames: Record<SnapshotSource, string> = {
  alarm: 'Тревожный кадр', thumbnail: 'Миниатюра тревоги', current: 'Дополнительный снимок',
};
const imageTypes = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

@Controller()
export class GalleryController {
  constructor(private readonly db: Database, private readonly settings: Settings, private readonly decoder: GalleryDecoder) {}

  private cameras() {
    return [...this.settings.cameras].map(([key, name], index) => {
      const [deviceId, channelId] = JSON.parse(key) as [string, string];
      return { key: String(index + 1), name, deviceId, channelId };
    });
  }

  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'private, no-store')
  @Header('Content-Security-Policy', csp)
  @Header('Referrer-Policy', 'no-referrer')
  async feed(@Query() query: Record<string, unknown>) {
    const filter = galleryFilters(query);
    const cameras = this.cameras();
    const camera = cameras.find(c => c.key === filter.values.camera);
    if (filter.values.camera && !camera) throw new BadRequestException('Неизвестная камера');
    const types = filter.kind ? kindFilter(filter.kind) : undefined;
    const before = filter.before ? await this.db.alarm.findUnique({
      where: { id: filter.before }, select: { id: true, occurredAt: true },
    }) : undefined;
    if (filter.before && !before) throw new NotFoundException();

    const groups = await this.db.alarm.findMany({
      where: {
        groupAnchorId: null,
        deviceId: camera?.deviceId,
        channelId: camera?.channelId,
        occurredAt: filter.dates,
        AND: [
          ...(types ? [{ OR: [types, { groupMembers: { some: types } }] }] : []),
          ...(before ? [{ OR: [
            { occurredAt: { lt: before.occurredAt } },
            { occurredAt: before.occurredAt, id: { lt: before.id } },
          ] }] : []),
        ],
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: pageSize + 1,
      select: groupSelect,
    });
    let next: string | undefined;
    if (groups.length > pageSize) {
      groups.pop();
      const params = new URLSearchParams(Object.entries(filter.values).filter(([, value]) => value));
      params.set('before', String(groups[groups.length - 1].id));
      next = `/?${params}`;
    }
    return feedPage(groups.map(group => this.describe(group).card), cameras, filter.values, next);
  }

  @Get('events/:id')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'private, no-store')
  @Header('Content-Security-Policy', csp)
  @Header('Referrer-Policy', 'no-referrer')
  async event(@Param('id') rawId: string) {
    const id = positiveId(rawId);
    const alarm = await this.db.alarm.findUnique({ where: { id }, select: groupSelect });
    if (!alarm) throw new NotFoundException();
    const group = alarm.groupAnchorId ? await this.db.alarm.findUnique({
      where: { id: alarm.groupAnchorId }, select: groupSelect,
    }) : alarm;
    if (!group) throw new NotFoundException();

    const { card, shots } = this.describe(group);
    const frames = shots.filter(shot => this.viewable(shot)).map(shot => ({
      id: shot.id, source: sourceNames[shot.source], at: shot.at,
    }));
    const current = shots.filter(shot => shot.source === 'current');
    const captured = current.filter(shot => this.viewable(shot)).length;
    const encrypted = !this.decoder.available && shots.some(shot => shot.fileName?.endsWith('.dhav'));
    const note = [
      current.some(shot => shot.status === 'pending') ? 'Съёмка продолжается. Обновите страницу через несколько секунд.'
        : current.length > 0 && captured < current.length ? `Дополнительные снимки: ${captured} из ${current.length}.` : '',
      encrypted ? 'Тревожный оригинал сохранён. Для просмотра требуется декодер Imou.' : '',
    ].filter(Boolean).join(' ');
    return eventPage(card, frames, note);
  }

  private describe(group: Group) {
    const alarms = [group, ...group.groupMembers];
    const shots = alarms.flatMap(alarm => alarm.snapshots
      .filter(frame => frame.source !== 'current' || alarm.captureLeader)
      .map(frame => ({
        ...frame, at: frame.source === 'current' ? frame.requestedAt ?? frame.dueAt : alarm.occurredAt,
      }))).sort((a, b) => +a.at - +b.at || a.id - b.id);
    const preview = shots.find(shot => shot.source !== 'current' && this.viewable(shot))
      ?? shots.find(shot => this.viewable(shot));
    const card: Card = {
      id: group.id,
      camera: this.settings.cameras.get(JSON.stringify([group.deviceId, group.channelId])) ?? 'Камера из архива',
      occurredAt: group.occurredAt,
      kinds: [...new Set(alarms.map(alarmKind))],
      previewId: preview?.id,
    };
    return { card, shots };
  }

  private viewable(frame: { status: string; fileName: string | null }) {
    return frame.status === 'saved' && Boolean(frame.fileName) &&
      (this.decoder.available || !frame.fileName?.endsWith('.dhav'));
  }

  @Get('snapshots/:id')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cross-Origin-Resource-Policy', 'same-origin')
  @Header('Referrer-Policy', 'no-referrer')
  async snapshot(@Param('id') rawId: string) {
    const id = positiveId(rawId);
    const frame = await this.db.snapshot.findUnique({
      where: { id },
      select: { fileName: true, status: true, alarm: { select: { deviceId: true } } },
    });
    const suffix = /^(?:[1-9]\d*)\.(jpg|png|webp|dhav)$/.exec(frame?.fileName ?? '')?.[1];
    if (!frame || !this.viewable(frame) || !suffix) throw new NotFoundException();
    const path = join(this.settings.snapshotDir, `${id}.${suffix}`);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => { throw new NotFoundException(); });
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new NotFoundException();
      if (suffix === 'dhav') {
        const bytes = await this.decoder.decode(await file.readFile(), frame.alarm.deviceId);
        await file.close();
        return new StreamableFile(bytes, { type: 'image/jpeg' });
      }
      return new StreamableFile(file.createReadStream(), {
        type: imageTypes[suffix as keyof typeof imageTypes], length: info.size,
      });
    } catch (error) {
      await file.close();
      throw error;
    }
  }
}
