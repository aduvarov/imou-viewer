import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class Database extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  async onModuleInit() {
    // Проверяем также наличие миграции до открытия HTTP-порта.
    await this.alarm.findFirst({ select: { id: true } });
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
