import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ok } from '../../common/http/response.js';
import { Public } from '../auth/decorators.js';
import { MAX_UPLOAD_BYTES } from '../files/uploads.service.js';
import { SubmitPublicApplicationDto, UploadApplicantDocumentDto } from './applicants.dto.js';
import { ApplicantsService } from './applicants.service.js';

function clientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || '0.0.0.0';
}

@ApiTags('Public Applications')
@Public()
@Controller('public/applications')
export class PublicApplicationsController {
  constructor(private readonly applicants: ApplicantsService) {}

  @Get(':token')
  async getApplication(@Param('token') token: string, @Req() req: Request) {
    return ok(await this.applicants.getPublicApplication(token, clientIp(req)));
  }

  @Post(':token/documents')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  async uploadDocument(
    @Param('token') token: string,
    @Body() body: UploadApplicantDocumentDto,
    @UploadedFile() file: { buffer: Buffer; size: number } | undefined,
    @Req() req: Request,
  ) {
    return ok(
      await this.applicants.uploadPublicApplicationDocument(token, body.kind, file, clientIp(req)),
    );
  }

  @Delete(':token/documents/:id')
  @HttpCode(204)
  async deleteDocument(
    @Param('token') token: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    await this.applicants.deletePublicApplicationDocument(token, id, clientIp(req));
  }

  @Post(':token')
  @HttpCode(200)
  async submitApplication(
    @Param('token') token: string,
    @Body() dto: SubmitPublicApplicationDto,
    @Req() req: Request,
  ) {
    return ok(await this.applicants.submitPublicApplication(token, dto, clientIp(req)));
  }
}
