import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { alarmKind } from './alarm-grouping';

export type Kind = ReturnType<typeof alarmKind>;
export const kindNames: Record<Kind, string> = {
  person: 'Человек',
  vehicle: 'Автомобиль',
  motion: 'Движение',
  intrusion: 'Вторжение в зону',
  trip: 'Пересечение линии',
};

const timeZone = 'Asia/Almaty';
const zoneOffset = new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' });
const displayTime = new Intl.DateTimeFormat('ru-KZ', {
  timeZone, day: 'numeric', month: 'long', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
export const localTime = (date: Date) => displayTime.format(date);
const localDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
});

function dayStart(input: string, next = false) {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(input)) throw new BadRequestException('Некорректная дата');
  const day = new Date(`${input}T00:00:00.000Z`);
  if (!Number.isFinite(+day) || day.toISOString().slice(0, 10) !== input) {
    throw new BadRequestException('Некорректная дата');
  }
  if (next) day.setUTCDate(day.getUTCDate() + 1);
  const offset = zoneOffset.formatToParts(new Date(+day + 12 * 3600000)).find(p => p.type === 'timeZoneName')?.value;
  const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(offset ?? '');
  if (!match) throw new Error('Asia/Almaty offset unavailable');
  const minutes = (Number(match[2]) * 60 + Number(match[3])) * (match[1] === '-' ? -1 : 1);
  return new Date(+day - minutes * 60000);
}

export function galleryFilters(query: Record<string, unknown>) {
  function value(key: string) {
    const item = query[key];
    if (item == null) return '';
    if (typeof item !== 'string') throw new BadRequestException('Некорректный фильтр');
    return item;
  }
  const camera = value('camera');
  const type = value('type');
  const today = localDate.format(new Date());
  const useDefaultPeriod = !Object.hasOwn(query, 'from') && !Object.hasOwn(query, 'to');
  const from = useDefaultPeriod ? today : value('from');
  const to = useDefaultPeriod ? today : value('to');
  const before = value('before');
  if (type && !Object.hasOwn(kindNames, type)) throw new BadRequestException('Неизвестный детектор');
  if (from && to && from > to) throw new BadRequestException('Проверьте порядок дат');
  const dates = { gte: from ? dayStart(from) : undefined, lt: to ? dayStart(to, true) : undefined };
  return {
    values: { camera, type, from, to },
    dates,
    canReset: Boolean(camera || type || from !== today || to !== today),
    kind: (type || undefined) as Kind | undefined,
    before: before ? positiveId(before) : undefined,
  };
}

export function positiveId(value: string) {
  if (!/^[1-9]\d{0,14}$/.test(value)) throw new BadRequestException('Некорректный идентификатор');
  const id = Number(value);
  if (id > 2147483647) throw new BadRequestException("Некорректный идентификатор");
  return id;
}

export function kindFilter(kind: Kind): Prisma.AlarmWhereInput {
  const person = 'detection.person.detected';
  const vehicle = 'detection.vehicle.detected';
  const motion = 'detection.motion.detected';
  const trip = 'detection.trip.detected';
  const explicitKinds = [person, vehicle, trip];
  if (kind === 'trip') return { msgType: trip };
  if (kind === 'person' || kind === 'vehicle') {
    return { OR: [
      { msgType: kind === 'person' ? person : vehicle },
      { msgType: { notIn: explicitKinds }, labelType: kind === 'person' ? 'humanAlarm' : 'carAlarm' },
    ] };
  }
  const withoutKnownLabel: Prisma.AlarmWhereInput = {
    OR: [{ labelType: null }, { labelType: { notIn: ['humanAlarm', 'carAlarm', 'motionAlarm'] } }],
  };
  if (kind === 'motion') return {
    msgType: { notIn: explicitKinds },
    OR: [{ labelType: 'motionAlarm' }, { msgType: motion, ...withoutKnownLabel }],
  };
  return { msgType: { notIn: [...explicitKinds, motion] }, ...withoutKnownLabel };
}
