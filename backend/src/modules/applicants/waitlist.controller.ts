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
import { ok } from '../../common/http/response.js';
import { RequirePermission } from '../auth/decorators.js';
import { CreateStaffWaitlistDto, ListWaitlistQueryDto } from './waitlist.dto.js';
import { WaitlistService } from './waitlist.service.js';

@ApiTags('Waitlist')
@ApiBearerAuth()
@Controller('waitlist')
export class WaitlistController {
  constructor(private readonly waitlist: WaitlistService) {}

  @Get()
  @RequirePermission('applicants:view')
  list(@Query() q: ListWaitlistQueryDto) {
    return this.waitlist.list(q);
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('applicants:update')
  async create(@Body() dto: CreateStaffWaitlistDto) {
    return ok(await this.waitlist.addByStaff(dto));
  }

  @Delete(':id')
  @RequirePermission('applicants:update')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.waitlist.removeByStaff(id));
  }
}
