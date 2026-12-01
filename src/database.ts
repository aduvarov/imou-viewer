import { Injectable, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class Database extends PrismaClient implements OnModuleInit, OnApplicationShutdown {
  async onModuleInit() {
    // Проверяем также наличие миграции до открытия HTTP-порта.
    await this.alarm.findFirst({ select: { id: true } });
    await this.snapshot.findFirst({ select: { id: true } });
  }

  async onApplicationShutdown() {
    await this.$disconnect();
  }
}
