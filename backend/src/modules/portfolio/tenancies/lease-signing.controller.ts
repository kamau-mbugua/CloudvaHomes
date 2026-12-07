import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ok } from '../../../common/http/response.js';
import { Public, RequirePermission } from '../../auth/decorators.js';
import { sendFile } from '../../files/uploads.controller.js';
import {
  CountersignLeaseRequestDto,
  CreateSignatureRequestDto,
  DeclineLeaseRequestDto,
  SignLeaseRequestDto,
} from './lease-signing.dto.js';
import { LeaseSigningService } from './lease-signing.service.js';

@ApiTags('Lease signing (staff)')
@ApiBearerAuth()
@Controller('tenancies/:id/signature-requests')
export class StaffLeaseSigningController {
  constructor(private readonly signing: LeaseSigningService) {}

  @Post()
  @RequirePermission('tenancies:update')
  async create(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateSignatureRequestDto) {
    return ok(await this.signing.create(id, dto));
  }

  @Get()
  @RequirePermission('tenancies:view')
  async list(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.signing.listForTenancy(id));
  }

  @Get(':rid/pdf')
  @RequirePermission('tenancies:view')
  @ApiProduces('application/pdf')
  async pdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('rid', ParseUUIDPipe) rid: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { upload, data } = await this.signing.staffPdf(id, rid);
    return sendFile(res, upload, data);
  }

  @Get(':rid/final-pdf')
  @RequirePermission('tenancies:view')
  @ApiProduces('application/pdf')
  async finalPdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('rid', ParseUUIDPipe) rid: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { upload, data } = await this.signing.staffFinalPdf(id, rid);
    return sendFile(res, upload, data);
  }

  @Post(':rid/countersign')
  @HttpCode(200)
  @RequirePermission('tenancies:update')
  async countersign(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('rid', ParseUUIDPipe) rid: string,
    @Body() dto: CountersignLeaseRequestDto,
  ) {
    return ok(await this.signing.countersign(id, rid, dto));
  }

  @Post(':rid/resend')
  @HttpCode(200)
  @RequirePermission('tenancies:update')
  async resend(@Param('id', ParseUUIDPipe) id: string, @Param('rid', ParseUUIDPipe) rid: string) {
    return ok(await this.signing.resend(id, rid));
  }

  @Post(':rid/cancel')
  @HttpCode(200)
  @RequirePermission('tenancies:update')
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Param('rid', ParseUUIDPipe) rid: string) {
    return ok(await this.signing.cancel(id, rid));
  }
}

@ApiTags('Public lease signing')
@Public()
@Controller('public/lease-signing')
export class PublicLeaseSigningController {
  constructor(private readonly signing: LeaseSigningService) {}

  @Get(':token')
  async get(@Param('token') token: string) {
    return ok(await this.signing.getPublic(token));
  }

  @Get(':token/pdf')
  @ApiProduces('application/pdf')
  async pdf(@Param('token') token: string, @Res({ passthrough: true }) res: Response) {
    const { upload, data } = await this.signing.publicPdf(token);
    return sendFile(res, upload, data);
  }

  @Get(':token/final-pdf')
  @ApiProduces('application/pdf')
  async finalPdf(@Param('token') token: string, @Res({ passthrough: true }) res: Response) {
    const { upload, data } = await this.signing.publicFinalPdf(token);
    return sendFile(res, upload, data);
  }

  @Post(':token/code')
  @HttpCode(200)
  async code(@Param('token') token: string) {
    return ok(await this.signing.sendPublicCode(token));
  }

  @Post(':token/sign')
  @HttpCode(200)
  async sign(@Param('token') token: string, @Body() dto: SignLeaseRequestDto) {
    return ok(await this.signing.signPublic(token, dto));
  }

  @Post(':token/decline')
  @HttpCode(200)
  async decline(@Param('token') token: string, @Body() dto: DeclineLeaseRequestDto) {
    return ok(await this.signing.declinePublic(token, dto));
  }
}
