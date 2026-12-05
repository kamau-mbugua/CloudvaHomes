import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { OwnerService } from '../agency/owner.service.js';
import {
  OwnerWorkOrdersQueryDto,
  WorkOrderNoteRequiredDto,
  WorkOrderOptionalNoteDto,
} from './work-orders.dto.js';
import { WorkOrdersService } from './work-orders.service.js';

/**
 * Owner portal work-order approval routes (phase 18, slice 3).
 * Lives in MaintenanceModule so AgencyModule never imports MaintenanceModule.
 * Every route wraps execution in `OwnerService.as(landlordId, ...)`, limiting reads and
 * writes strictly to that active landlord's agency and properties.
 */
@ApiTags('Owner portal')
@ApiBearerAuth()
@Controller('owner/landlords')
export class OwnerWorkOrdersController {
  constructor(
    private readonly owner: OwnerService,
    private readonly workOrders: WorkOrdersService,
  ) {}

  @Get(':landlordId/work-orders')
  async list(
    @Param('landlordId', ParseUUIDPipe) landlordId: string,
    @Query() q: OwnerWorkOrdersQueryDto,
  ) {
    return ok(await this.owner.as(landlordId, () => this.workOrders.listForOwner(q.status)));
  }

  @Post(':landlordId/work-orders/:id/approve')
  @HttpCode(200)
  async approve(
    @Param('landlordId', ParseUUIDPipe) landlordId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: WorkOrderOptionalNoteDto,
  ) {
    return ok(await this.owner.as(landlordId, () => this.workOrders.ownerApprove(id, dto)));
  }

  @Post(':landlordId/work-orders/:id/decline')
  @HttpCode(200)
  async decline(
    @Param('landlordId', ParseUUIDPipe) landlordId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: WorkOrderNoteRequiredDto,
  ) {
    return ok(await this.owner.as(landlordId, () => this.workOrders.ownerDecline(id, dto)));
  }
}
