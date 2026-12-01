import {
  BadRequestException, Body, Controller, Get, Headers, HttpCode, NotFoundException,
  Param, Post, ServiceUnavailableException, UnsupportedMediaTypeException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { groupAlarm } from './alarm-grouping';
import { authenticatedPayload, equalSecret } from './callback-auth';
import { isObject, Settings } from './config';
import { Database } from './database';

const detectors = new Set([
  'detection.motion.detected',
  'detection.person.detected',
  'detection.vehicle.detected',
  'detection.intrusion.detected',
]);

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

@Controller('imou/callback')
export class CallbackController {
  constructor(private readonly settings: Settings, private readonly db: Database) {}

  private checkPath(secret: string) {
    if (!equalSecret(secret, this.settings.callbackSecret)) throw new NotFoundException();
  }

  @Get(':secret')
  probe(@Param('secret') secret: string) {
    this.checkPath(secret);
    return 'ok';
  }

  @Post(':secret')
  @HttpCode(200)
  async receive(@Param('secret') secret: string, @Body() body: unknown,
                @Headers() headers: Record<string, string | undefined>) {
    const receivedAt = new Date();
    this.checkPath(secret);
    if (!headers['transfer-encoding'] && Number(headers['content-length'] ?? 0) === 0) return 'ok';
    if (body === undefined) throw new UnsupportedMediaTypeException();
    if (!isObject(body)) throw new BadRequestException();
    if (!Object.keys(body).length) return 'ok';

    const event = authenticatedPayload(body, this.settings);
    const { msgType, deviceId, channelId, alarmId, time, thumbUrl, labelType } = event;
    if (!text(msgType)) throw new BadRequestException();
    if (!detectors.has(msgType)) {
      if (msgType === 'detection.trip.detected' &&
          this.settings.cameras.has(JSON.stringify([deviceId, channelId]))) {
        console.info(`Callback Imou получен: ${msgType}, пропущен фильтром архива`);
      }
      return 'ok';
    }
    if (!text(deviceId) || !text(channelId) || !text(alarmId)) throw new BadRequestException();
    if (!this.settings.cameras.has(JSON.stringify([deviceId, channelId]))) return 'ok';

    if (typeof time !== 'number' || !Number.isSafeInteger(time) || time < 0 ||
        time > 253402300799) throw new BadRequestException();
    const occurredAt = new Date(time * 1000);
    const picUrls: unknown = event.picUrlArray ?? [];
    if (!Array.isArray(picUrls) || !picUrls.every(text) ||
        (thumbUrl != null && typeof thumbUrl !== 'string')) throw new BadRequestException();

    const snapshots: Prisma.SnapshotCreateWithoutAlarmInput[] = [...new Set(picUrls)].map(url => ({
      source: 'alarm', url, dueAt: receivedAt,
    }));
    if (snapshots.length === 0 && thumbUrl) {
      snapshots.push({ source: 'thumbnail', url: thumbUrl, dueAt: receivedAt });
    }
    for (const delay of [0, 3000, 6000]) {
      snapshots.push({ source: 'current', dueAt: new Date(receivedAt.getTime() + delay) });
    }

    try {
      await this.db.$transaction(async tx => {
        const alarm = await tx.alarm.create({ data: {
          deviceId, channelId, alarmId, msgType, occurredAt,
          receivedAt, picUrls, thumbUrl,
          labelType: typeof labelType === 'string' ? labelType : null,
          snapshots: { create: snapshots },
        } });
        await groupAlarm(tx, alarm);
      });
    } catch (error: unknown) {
      // Единственный пользовательский уникальный ключ — (deviceId, channelId, alarmId).
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 'ok';
      console.error('Сбой записи тревоги в SQLite');
      throw new ServiceUnavailableException();
    }
    console.info(`Тревога ${msgType} ${occurredAt.toISOString()}`);
    return 'ok';
  }
}
