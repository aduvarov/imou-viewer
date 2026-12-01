ALTER TABLE "Alarm" ADD COLUMN "labelType" TEXT;

CREATE TABLE "Snapshot" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "alarmId" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "dueAt" DATETIME NOT NULL,
    "requestedAt" DATETIME,
    "fileName" TEXT,
    "url" TEXT,
    "failure" TEXT,
    CONSTRAINT "Snapshot_alarmId_fkey" FOREIGN KEY ("alarmId") REFERENCES "Alarm" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "Snapshot_status_dueAt_idx" ON "Snapshot"("status", "dueAt");
