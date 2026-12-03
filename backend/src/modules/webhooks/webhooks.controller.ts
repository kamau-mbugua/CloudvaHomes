import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { OwnerOnly, Public, RequireOrg } from '../auth/decorators.js';
import { JobsGuard } from '../jobs/job-auth.js';
import { WebhookSweepService } from './webhook-sweep.service.js';
import {
  CreateWebhookEndpointDto,
  ListWebhookDeliveriesQueryDto,
  UpdateWebhookEndpointDto,
  WebhookSweepJobDto,
} from './webhooks.dto.js';
import { WebhooksService } from './webhooks.service.js';

@ApiTags('Webhooks')
@ApiBearerAuth()
@RequireOrg()
@OwnerOnly()
@Controller('webhook-endpoints')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Get()
  async list() {
    return ok(await this.webhooks.list());
  }

  @Get('events')
  async events() {
    return ok(await this.webhooks.listEvents());
  }

  @Post()
  async create(@Body() dto: CreateWebhookEndpointDto) {
    return ok(await this.webhooks.create(dto));
  }

  @Patch(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateWebhookEndpointDto) {
    return ok(await this.webhooks.update(id, dto));
  }

  @Post(':id/rotate-secret')
  @HttpCode(200)
  async rotateSecret(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.webhooks.rotateSecret(id));
  }

  @Post(':id/enable')
  @HttpCode(200)
  async enable(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.webhooks.enable(id));
  }

  @Post(':id/disable')
  @HttpCode(200)
  async disable(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.webhooks.disable(id));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.webhooks.remove(id);
  }

  @Post(':id/test')
  @HttpCode(200)
  async test(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.webhooks.sendTest(id));
  }

  @Get(':id/deliveries')
  async deliveries(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListWebhookDeliveriesQueryDto,
  ) {
    return this.webhooks.listDeliveries(id, query);
  }

  @Post(':id/deliveries/:deliveryId/resend')
  @HttpCode(200)
  async resend(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('deliveryId', ParseUUIDPipe) deliveryId: string,
  ) {
    return ok(await this.webhooks.resendDelivery(id, deliveryId));
  }
}

@ApiExcludeController()
@Public()
@UseGuards(JobsGuard)
@Controller('internal/jobs')
export class WebhookJobsController {
  constructor(private readonly sweep: WebhookSweepService) {}

  @Post('webhook-sweep')
  @HttpCode(200)
  async webhookSweep(@Body() dto: WebhookSweepJobDto) {
    const now = dto.now ? new Date(dto.now) : undefined;
    return ok(await this.sweep.runSweep(now));
  }
}
