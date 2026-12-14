import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ok } from '../../../common/http/response.js';
import { RequirePermission } from '../../auth/decorators.js';
import { UpdateCalendarFeedDto } from './calendar-feeds.dto.js';
import { CalendarFeedsService } from './calendar-feeds.service.js';

@ApiTags('Short Stays - Calendar Feeds')
@ApiBearerAuth()
@Controller('host/calendar-feeds')
export class CalendarFeedsController {
  constructor(private readonly feeds: CalendarFeedsService) {}

  @Patch(':id')
  @RequirePermission('listings:update')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCalendarFeedDto) {
    return ok(await this.feeds.update(id, dto));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('listings:update')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.feeds.remove(id);
  }

  @Post(':id/sync')
  @HttpCode(200)
  @RequirePermission('listings:update')
  async syncNow(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.feeds.syncNow(id));
  }
}

@ApiTags('Short Stays - Calendar Feeds')
@ApiBearerAuth()
@Controller('host/calendar-conflicts')
export class CalendarConflictsController {
  constructor(private readonly feeds: CalendarFeedsService) {}

  @Post(':id/dismiss')
  @HttpCode(200)
  @RequirePermission('bookings:update')
  async dismiss(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.feeds.dismissConflict(id));
  }
}
