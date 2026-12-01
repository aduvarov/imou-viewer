import { Alarm, Prisma } from '@prisma/client';

const groupWindowMs = 5000;

export function alarmKind({ msgType, labelType }: Pick<Alarm, 'msgType' | 'labelType'>) {
  switch (msgType) {
    case 'detection.trip.detected':
      return 'trip';
    case 'detection.person.detected':
      return 'person';
    case 'detection.vehicle.detected':
      return 'vehicle';
  }
  switch (labelType) {
    case 'humanAlarm':
      return 'person';
    case 'carAlarm':
      return 'vehicle';
    case 'motionAlarm':
      return 'motion';
  }
  return msgType === 'detection.motion.detected' ? 'motion' : 'intrusion';
}

function closestDetector(motion: Alarm, detectors: Alarm[]): number | null {
  let distance = groupWindowMs + 1;
  let anchorId: number | null = null;
  for (const detector of detectors) {
    const difference = Math.abs(+motion.occurredAt - +detector.occurredAt);
    if (difference === distance && difference <= groupWindowMs) anchorId = null;
    if (difference < distance) {
      distance = difference;
      anchorId = detector.id;
    }
  }
  return anchorId;
}

export async function groupAlarm(tx: Prisma.TransactionClient, alarm: Alarm) {
  const kind = alarmKind(alarm);
  if (kind === 'intrusion' || kind === 'trip') return;
  const time = alarm.occurredAt.getTime();
  const range = kind === 'motion' ? groupWindowMs : 2 * groupWindowMs;
  const nearby = await tx.alarm.findMany({
    where: {
      deviceId: alarm.deviceId,
      channelId: alarm.channelId,
      occurredAt: { gte: new Date(time - range), lte: new Date(time + range) },
    },
  });
  const detectors = nearby.filter(item => {
    const detector = alarmKind(item);
    return detector === 'person' || detector === 'vehicle';
  });
  const motions = kind === 'motion' ? [alarm] : nearby.filter(item =>
    alarmKind(item) === 'motion' && Math.abs(+item.occurredAt - time) <= groupWindowMs);

  // Новое конкретное событие может стать ближайшим для уже привязанного движения.
  const changedGroups = new Set<number>([alarm.id]);
  for (const motion of motions) {
    const anchorId = closestDetector(motion, detectors);
    if (motion.groupAnchorId === anchorId) continue;
    changedGroups.add(motion.groupAnchorId ?? motion.id);
    changedGroups.add(anchorId ?? motion.id);
    await tx.alarm.update({ where: { id: motion.id }, data: { groupAnchorId: anchorId } });
  }

  const anchors = [...changedGroups];
  const members = await tx.alarm.findMany({
    where: { OR: [{ id: { in: anchors } }, { groupAnchorId: { in: anchors } }] },
    orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
    select: { id: true, groupAnchorId: true, captureLeader: true },
  });
  const groupsWithLeader = new Set<number>();
  for (const member of members) {
    const anchor = member.groupAnchorId ?? member.id;
    if (!changedGroups.has(anchor)) continue;
    const captureLeader = !groupsWithLeader.has(anchor);
    groupsWithLeader.add(anchor);
    if (captureLeader !== member.captureLeader) {
      await tx.alarm.update({ where: { id: member.id }, data: { captureLeader } });
    }
  }
}
