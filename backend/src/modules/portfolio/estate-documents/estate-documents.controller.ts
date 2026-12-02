import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ok } from '../../../common/http/response.js';
import { RequirePermission } from '../../auth/decorators.js';
import { CreateEstateDocumentDto, ListEstateDocumentsQueryDto } from './estate-documents.dto.js';
import { EstateDocumentsService } from './estate-documents.service.js';

@ApiTags('Estate Documents')
@ApiBearerAuth()
@Controller('estate-documents')
export class EstateDocumentsController {
  constructor(private readonly docs: EstateDocumentsService) {}

  @Get()
  @RequirePermission('properties:view')
  async list(@Query() q: ListEstateDocumentsQueryDto) {
    return ok(await this.docs.list(q));
  }

  @Post()
  @RequirePermission('properties:update')
  async create(@Body() dto: CreateEstateDocumentDto) {
    return ok(await this.docs.create(dto));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('properties:update')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.docs.remove(id);
  }
}
