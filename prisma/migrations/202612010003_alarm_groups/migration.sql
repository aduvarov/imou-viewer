ALTER TABLE "Alarm" ADD COLUMN "groupAnchorId" INTEGER REFERENCES "Alarm"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Alarm" ADD COLUMN "captureLeader" BOOLEAN NOT NULL DEFAULT true;
CREATE INDEX "Alarm_deviceId_channelId_occurredAt_idx" ON "Alarm"("deviceId", "channelId", "occurredAt");
CREATE INDEX "Alarm_groupAnchorId_idx" ON "Alarm"("groupAnchorId");
