import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ok } from '../../../common/http/response.js';
import { RequirePermission } from '../../auth/decorators.js';
import { sendFile } from '../../files/uploads.controller.js';
import { AttachAddendumSignedCopyDto, CreateLeaseAddendumDto } from './lease-addenda.dto.js';
import { LeaseAddendaService } from './lease-addenda.service.js';

@ApiTags('Lease addenda (staff)')
@ApiBearerAuth()
@Controller('tenancies/:id/addenda')
export class LeaseAddendaController {
  constructor(private readonly addenda: LeaseAddendaService) {}

  @Post()
  @RequirePermission('tenancies:update')
  async create(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateLeaseAddendumDto) {
    return ok(await this.addenda.create(id, dto));
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermission('tenancies:update')
  @ApiProduces('application/pdf')
  async preview(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateLeaseAddendumDto,
    @Res() res: Response,
  ) {
    const pdf = await this.addenda.preview(id, dto);
    res
      .status(200)
      .setHeader('Content-Type', 'application/pdf')
      .setHeader('Content-Disposition', 'inline; filename="Lease-Addendum-Preview.pdf"')
      .setHeader('Cache-Control', 'no-store')
      .send(pdf);
  }

  @Get()
  @RequirePermission('tenancies:view')
  async list(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.addenda.listForTenancy(id));
  }

  @Get(':aid/pdf')
  @RequirePermission('tenancies:view')
  @ApiProduces('application/pdf')
  async paperPdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('aid', ParseUUIDPipe) aid: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { upload, data } = await this.addenda.paperPdf(id, aid);
    return sendFile(res, upload, data);
  }

  @Post(':aid/signed-copy')
  @HttpCode(200)
  @RequirePermission('tenancies:update')
  async attachSignedCopy(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('aid', ParseUUIDPipe) aid: string,
    @Body() dto: AttachAddendumSignedCopyDto,
  ) {
    return ok(await this.addenda.attachSignedCopy(id, aid, dto));
  }

  @Get(':aid/signed-copy')
  @RequirePermission('tenancies:view')
  async signedCopy(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('aid', ParseUUIDPipe) aid: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { upload, data } = await this.addenda.signedCopy(id, aid);
    return sendFile(res, upload, data);
  }

  @Post(':aid/withdraw')
  @HttpCode(200)
  @RequirePermission('tenancies:update')
  async withdraw(@Param('id', ParseUUIDPipe) id: string, @Param('aid', ParseUUIDPipe) aid: string) {
    return ok(await this.addenda.withdraw(id, aid));
  }
}
