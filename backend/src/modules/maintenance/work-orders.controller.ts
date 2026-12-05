import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ok } from '../../common/http/response.js';
import { Public, RequirePermission } from '../auth/decorators.js';
import { sendFile } from '../files/uploads.controller.js';
import { MAX_PHOTO_UPLOAD_BYTES } from '../files/uploads.service.js';
import {
  ApproveWorkOrderQuoteDto,
  CancelWorkOrderDto,
  CreateWorkOrderDto,
  RateWorkOrderDto,
  RecordLandlordApprovalDto,
  SendWorkOrderDto,
  UpdateWorkOrderDto,
  VendorDeclineWorkOrderDto,
  VendorDoneWorkOrderDto,
  VendorQuoteWorkOrderDto,
  VendorUpdateWorkOrderDto,
  VerifyWorkOrderDto,
  WorkOrderNoteRequiredDto,
} from './work-orders.dto.js';
import { WorkOrdersService } from './work-orders.service.js';

@ApiTags('Work Orders')
@ApiBearerAuth()
@Controller()
export class WorkOrdersController {
  constructor(private readonly workOrders: WorkOrdersService) {}

  @Get('maintenance-requests/:id/work-orders')
  @RequirePermission('maintenance:view')
  async listForRequest(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.workOrders.listForRequest(id));
  }

  @Post('maintenance-requests/:id/work-orders')
  @RequirePermission('maintenance:update')
  async create(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateWorkOrderDto) {
    return ok(await this.workOrders.create(id, dto));
  }

  @Get('work-orders/:id')
  @RequirePermission('maintenance:view')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.workOrders.get(id));
  }

  @Patch('work-orders/:id')
  @RequirePermission('maintenance:update')
  async edit(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateWorkOrderDto) {
    return ok(await this.workOrders.edit(id, dto));
  }

  @Post('work-orders/:id/send')
  @HttpCode(200)
  @RequirePermission('maintenance:update')
  async send(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SendWorkOrderDto) {
    return ok(await this.workOrders.send(id, dto));
  }

  @Post('work-orders/:id/request-landlord-approval')
  @HttpCode(200)
  @RequirePermission('maintenance:update')
  async requestLandlordApproval(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.workOrders.requestLandlordApproval(id));
  }

  @Post('work-orders/:id/landlord-approval')
  @HttpCode(200)
  @RequirePermission('work-orders:approve')
  async recordLandlordApproval(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RecordLandlordApprovalDto,
  ) {
    return ok(await this.workOrders.recordLandlordApproval(id, dto));
  }

  @Post('work-orders/:id/approve-quote')
  @HttpCode(200)
  @RequirePermission('maintenance:update')
  async approveQuote(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApproveWorkOrderQuoteDto,
  ) {
    return ok(await this.workOrders.approveQuote(id, dto));
  }

  @Post('work-orders/:id/reject-quote')
  @HttpCode(200)
  @RequirePermission('maintenance:update')
  async rejectQuote(@Param('id', ParseUUIDPipe) id: string, @Body() dto: WorkOrderNoteRequiredDto) {
    return ok(await this.workOrders.rejectQuote(id, dto));
  }

  @Post('work-orders/:id/verify')
  @HttpCode(200)
  @RequirePermission('maintenance:update')
  async verify(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VerifyWorkOrderDto) {
    return ok(await this.workOrders.verify(id, dto));
  }

  @Put('work-orders/:id/rating')
  @RequirePermission('maintenance:update')
  async rateVendor(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RateWorkOrderDto) {
    return ok(await this.workOrders.rateVendor(id, dto));
  }

  @Post('work-orders/:id/send-back')
  @HttpCode(200)
  @RequirePermission('maintenance:update')
  async sendBack(@Param('id', ParseUUIDPipe) id: string, @Body() dto: WorkOrderNoteRequiredDto) {
    return ok(await this.workOrders.sendBack(id, dto));
  }

  @Post('work-orders/:id/cancel')
  @HttpCode(200)
  @RequirePermission('maintenance:update')
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelWorkOrderDto) {
    return ok(await this.workOrders.cancel(id, dto));
  }

  @Get('work-orders/:id/link')
  @RequirePermission('maintenance:update')
  async link(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.workOrders.getLink(id));
  }

  @Post('work-orders/:id/link/rotate')
  @HttpCode(200)
  @RequirePermission('maintenance:update')
  async rotateLink(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.workOrders.rotateLink(id));
  }

  @Get('work-orders/:id/photos/:uploadId')
  @RequirePermission('maintenance:view')
  async photo(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { upload, data } = await this.workOrders.staffPhotoContent(id, uploadId);
    return sendFile(res, upload, data);
  }
}

@ApiTags('Public Work Orders')
@Public()
@Controller('public/work-orders/:token')
export class PublicWorkOrdersController {
  constructor(private readonly workOrders: WorkOrdersService) {}

  @Get()
  async get(@Param('token') token: string) {
    return ok(await this.workOrders.getPublicWorkOrder(token));
  }

  @Get('photos/:uploadId')
  async photo(
    @Param('token') token: string,
    @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { upload, data } = await this.workOrders.publicWorkOrderPhotoContent(token, uploadId);
    return sendFile(res, upload, data);
  }

  @Post('photos')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_PHOTO_UPLOAD_BYTES } }))
  async uploadPhoto(
    @Param('token') token: string,
    @UploadedFile() file?: { buffer: Buffer; size: number },
  ) {
    return ok(await this.workOrders.uploadPublicWorkOrderPhoto(token, file));
  }

  @Post('accept')
  @HttpCode(200)
  async accept(@Param('token') token: string) {
    return ok(await this.workOrders.acceptPublic(token));
  }

  @Post('start')
  @HttpCode(200)
  async start(@Param('token') token: string) {
    return ok(await this.workOrders.startPublic(token));
  }

  @Post('decline')
  @HttpCode(200)
  async decline(@Param('token') token: string, @Body() dto: VendorDeclineWorkOrderDto) {
    return ok(await this.workOrders.declinePublic(token, dto));
  }

  @Post('quote')
  @HttpCode(200)
  async quote(@Param('token') token: string, @Body() dto: VendorQuoteWorkOrderDto) {
    return ok(await this.workOrders.quotePublic(token, dto));
  }

  @Post('updates')
  @HttpCode(200)
  async addUpdate(@Param('token') token: string, @Body() dto: VendorUpdateWorkOrderDto) {
    return ok(await this.workOrders.addPublicUpdate(token, dto));
  }

  @Post('done')
  @HttpCode(200)
  async done(@Param('token') token: string, @Body() dto: VendorDoneWorkOrderDto) {
    return ok(await this.workOrders.markDonePublic(token, dto));
  }
}
