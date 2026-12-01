import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ok } from '../../common/http/response.js';
import { RequirePermission } from '../auth/decorators.js';
import {
  BookStaffViewingDto,
  CancelViewingDto,
  CloseApplicantDto,
  ConvertApplicantDto,
  CreateApplicantDto,
  CreateApplicantNoteDto,
  ListApplicantsQueryDto,
  ListViewingsQueryDto,
  SaveViewingSlotsDto,
} from './applicants.dto.js';
import { ApplicantsService } from './applicants.service.js';

@ApiTags('Applicants & Viewings')
@ApiBearerAuth()
@Controller()
export class ApplicantsController {
  constructor(private readonly applicants: ApplicantsService) {}

  @Get('properties/:id/viewing-slots')
  @RequirePermission('applicants:view')
  async getViewingSlots(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.applicants.getViewingSlots(id));
  }

  @Put('properties/:id/viewing-slots')
  @RequirePermission('applicants:update')
  async saveViewingSlots(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveViewingSlotsDto) {
    return ok(await this.applicants.saveViewingSlots(id, dto));
  }

  @Get('applicants')
  @RequirePermission('applicants:view')
  async listApplicants(@Query() q: ListApplicantsQueryDto) {
    return this.applicants.listApplicants(q);
  }

  @Get('applicants/:id')
  @RequirePermission('applicants:view')
  async getApplicant(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.applicants.getApplicant(id));
  }

  @Get('applicants/:id/id-number')
  @RequirePermission('applicants:view')
  async revealIdNumber(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.applicants.revealApplicantIdNumber(id));
  }

  @Post('applicants/:id/invite')
  @HttpCode(200)
  @RequirePermission('applicants:update')
  async invite(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.applicants.inviteApplicant(id));
  }

  @Get('applicants/:id/invite-link')
  @RequirePermission('applicants:update')
  async getInviteLink(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.applicants.getApplicantInviteLink(id));
  }

  @Post('applicants/:id/approve')
  @HttpCode(200)
  @RequirePermission('applicants:update')
  async approve(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.applicants.approveApplicant(id));
  }

  @Post('applicants/:id/convert')
  @HttpCode(200)
  @RequirePermission('applicants:update', 'tenancies:create')
  async convert(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ConvertApplicantDto) {
    return ok(await this.applicants.convertApplicantToTenant(id, dto));
  }

  @Post('applicants')
  @RequirePermission('applicants:update')
  async createApplicant(@Body() dto: CreateApplicantDto) {
    return ok(await this.applicants.createApplicant(dto));
  }

  @Post('applicants/:id/notes')
  @RequirePermission('applicants:update')
  async addNote(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateApplicantNoteDto) {
    return ok(await this.applicants.addNote(id, dto));
  }

  @Post('applicants/:id/reject')
  @HttpCode(200)
  @RequirePermission('applicants:update')
  async reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseApplicantDto) {
    return ok(await this.applicants.closeApplicant(id, 'REJECTED', dto));
  }

  @Post('applicants/:id/withdraw')
  @HttpCode(200)
  @RequirePermission('applicants:update')
  async withdraw(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseApplicantDto) {
    return ok(await this.applicants.closeApplicant(id, 'WITHDRAWN', dto));
  }

  @Post('applicants/:id/viewings')
  @RequirePermission('applicants:update')
  async bookViewing(@Param('id', ParseUUIDPipe) id: string, @Body() dto: BookStaffViewingDto) {
    return ok(await this.applicants.bookStaffViewing(id, dto));
  }

  @Get('viewings')
  @RequirePermission('applicants:view')
  async listViewings(@Query() q: ListViewingsQueryDto) {
    return this.applicants.listViewings(q);
  }

  @Post('viewings/:id/cancel')
  @HttpCode(200)
  @RequirePermission('applicants:update')
  async cancelViewing(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelViewingDto) {
    return ok(await this.applicants.cancelViewing(id, dto));
  }

  @Post('viewings/:id/attended')
  @HttpCode(200)
  @RequirePermission('applicants:update')
  async markAttended(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.applicants.markViewingOutcome(id, 'ATTENDED'));
  }

  @Post('viewings/:id/no-show')
  @HttpCode(200)
  @RequirePermission('applicants:update')
  async markNoShow(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.applicants.markViewingOutcome(id, 'NO_SHOW'));
  }
}
