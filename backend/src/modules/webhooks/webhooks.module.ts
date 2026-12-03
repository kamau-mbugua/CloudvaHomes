import { Module } from '@nestjs/common';
import { HttpWebhookTransport, WEBHOOK_TRANSPORT } from '../../common/http/safe-webhook-request.js';
import { JobsGuard, JobTokenVerifier } from '../jobs/job-auth.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { WebhookSweepService } from './webhook-sweep.service.js';
import { WebhookJobsController, WebhooksController } from './webhooks.controller.js';
import { WebhooksService } from './webhooks.service.js';

@Module({
  imports: [NotificationsModule],
  controllers: [WebhooksController, WebhookJobsController],
  providers: [
    WebhooksService,
    WebhookSweepService,
    JobTokenVerifier,
    JobsGuard,
    { provide: WEBHOOK_TRANSPORT, useClass: HttpWebhookTransport },
  ],
  exports: [WebhooksService, WebhookSweepService],
})
export class WebhooksModule {}
