-- CreateTable
CREATE TABLE "Alarm" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "deviceId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "alarmId" TEXT NOT NULL,
    "msgType" TEXT NOT NULL,
    "occurredAt" DATETIME NOT NULL,
    "receivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "picUrls" JSONB NOT NULL,
    "thumbUrl" TEXT
);

-- CreateIndex
CREATE UNIQUE INDEX "Alarm_deviceId_channelId_alarmId_key" ON "Alarm"("deviceId", "channelId", "alarmId");

