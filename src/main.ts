import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { access, constants, mkdir } from 'node:fs/promises';
import { ConfigError, Settings } from './config';
import { Database } from './database';
import { CallbackController } from './callback.controller';
import { ImouClient } from './imou-client';
import { ImageStorage } from './image-storage';
import { SnapshotWorker } from './snapshot-worker';
import { GalleryController } from './gallery.controller';
import { GalleryDecoder } from './gallery-decoder';
import { SnapshotJpeg } from './snapshot-jpeg';

@Module({
  controllers: [CallbackController, GalleryController],
  providers: [Database, Settings, ImouClient, ImageStorage, SnapshotWorker, GalleryDecoder, SnapshotJpeg],
})
class AppModule {}

async function bootstrap() {
  process.umask(0o077);
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  const settings = app.get(Settings);
  await mkdir(settings.snapshotDir, { recursive: true, mode: 0o700 });
  await access(settings.snapshotDir, constants.W_OK | constants.X_OK);
  app.enableShutdownHooks();
  await app.listen(settings.port, settings.host);
  app.get(SnapshotWorker).start();
  console.info('Приёмник Imou запущен');
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? error.message : 'Ошибка запуска. Проверьте адрес, права на каталоги и миграции SQLite.');
  process.exitCode = 1;
});
