import { Module } from '@nestjs/common';
import { MaintenanceModule } from '../maintenance/maintenance.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { PublicApiController } from './public-api.controller.js';
import { PublicApiService } from './public-api.service.js';

@Module({
  imports: [PaymentsModule, MaintenanceModule, NotificationsModule],
  controllers: [PublicApiController],
  providers: [PublicApiService],
})
export class PublicApiModule {}
