import { BadRequestException, Controller, Get, Header, NotFoundException, Param, Query, StreamableFile } from '@nestjs/common';
import { Prisma, SnapshotSource } from '@prisma/client';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { alarmKind } from './alarm-grouping';
import { Settings } from './config';
import { Database } from './database';
import { GalleryDecoder } from './gallery-decoder';
import { SnapshotJpeg } from './snapshot-jpeg';
import { feedParams, galleryFilters, kindFilter, positiveId } from './gallery-query';
import { Card, eventPage, feedPage, filterScript } from './gallery-view';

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
  constructor(
    private readonly db: Database,
    private readonly settings: Settings,
    private readonly decoder: GalleryDecoder,
    private readonly jpeg: SnapshotJpeg,
  ) {}

  private cameras() {
    return [...this.settings.cameras].map(([key, name], index) => {
      const [deviceId, channelId] = JSON.parse(key) as [string, string];
      return { key: String(index + 1), name, deviceId, channelId };
    });
  }

  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'private, no-store')
  @Header('Content-Security-Policy', csp + "; script-src 'self'")
  @Header('Referrer-Policy', 'no-referrer')
  async feed(@Query() query: Record<string, unknown>) {
    const filter = galleryFilters(query);
    const cameras = this.cameras();
    const selected = cameras.filter(camera => filter.values.cameras.includes(camera.key));
    if (selected.length !== filter.values.cameras.length) throw new BadRequestException('Неизвестная камера');

    const types = filter.values.kinds.map(kindFilter);
    const where: Prisma.AlarmWhereInput = {
      groupAnchorId: null,
      occurredAt: filter.dates,
      AND: [
        ...(selected.length ? [{ OR: selected.map(({ deviceId, channelId }) => ({ deviceId, channelId })) }] : []),
        ...(types.length ? [{ OR: [...types, { groupMembers: { some: { OR: types } } }] }] : []),
      ],
    };

    const anchor = filter.cursor ? await this.db.alarm.findUnique({
      where: { id: filter.cursor.id }, select: { id: true, occurredAt: true },
    }) : undefined;
    if (filter.cursor && !anchor) throw new NotFoundException();

    const movingNewer = filter.cursor?.key === 'after';
    const order = movingNewer ? 'asc' : 'desc';
    const groups = await this.db.alarm.findMany({
      where: anchor ? { AND: [where, this.relativeTo(anchor, movingNewer)] } : where,
      orderBy: [{ occurredAt: order }, { id: order }],
      take: pageSize + 1,
      select: groupSelect,
    });
    const hasMoreInDirection = groups.length > pageSize;
    if (hasMoreInDirection) groups.pop();
    if (movingNewer) groups.reverse();

    const first = groups[0];
    const last = groups.at(-1);
    const oppositeAnchor = movingNewer ? last : first;
    const hasOpposite = anchor && oppositeAnchor ? Boolean(await this.db.alarm.findFirst({
      where: { AND: [where, this.relativeTo(oppositeAnchor, !movingNewer)] },
      select: { id: true },
    })) : false;
    const hasNewer = movingNewer ? hasMoreInDirection : hasOpposite;
    const hasOlder = movingNewer ? hasOpposite : hasMoreInDirection;

    return feedPage(groups.map(group => this.describe(group).card), cameras, filter, {
      newer: hasNewer && first ? `/?${feedParams(filter.values, { key: 'after', id: first.id })}` : undefined,
      older: hasOlder && last ? `/?${feedParams(filter.values, { key: 'before', id: last.id })}` : undefined,
      current: feedParams(filter.values, filter.cursor),
    });
  }

  private relativeTo(anchor: { occurredAt: Date; id: number }, newer: boolean): Prisma.AlarmWhereInput {
    const op = newer ? 'gt' : 'lt';
    return { OR: [
      { occurredAt: { [op]: anchor.occurredAt } },
      { occurredAt: anchor.occurredAt, id: { [op]: anchor.id } },
    ] };
  }

  @Get('gallery-filters.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'private, max-age=300')
  @Header('X-Content-Type-Options', 'nosniff')
  filtersScript() {
    return filterScript;
  }

  @Get('events/:id')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'private, no-store')
  @Header('Content-Security-Policy', csp)
  @Header('Referrer-Policy', 'no-referrer')
  async event(@Param('id') rawId: string, @Query() query: Record<string, unknown>) {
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
    const filter = galleryFilters(query);
    const back = Object.keys(query).length ? `/?${feedParams(filter.values, filter.cursor)}#event-${card.id}` : '/';
    return eventPage(card, frames, note, back);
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
      select: { fileName: true, status: true },
    });
    const suffix = /^(?:[1-9]\d*)\.(jpg|png|webp|dhav)$/.exec(frame?.fileName ?? '')?.[1];
    if (!frame || !this.viewable(frame) || !suffix) throw new NotFoundException();
    const fileName = suffix === 'dhav' ? await this.jpeg.ensure(id) : `${id}.${suffix}`;
    const path = join(this.settings.snapshotDir, fileName);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => { throw new NotFoundException(); });
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new NotFoundException();
      return new StreamableFile(file.createReadStream(), {
        type: imageTypes[suffix === 'dhav' ? 'jpg' : suffix as keyof typeof imageTypes], length: info.size,
      });
    } catch (error) {
      await file.close();
      throw error;
    }
  }
}
