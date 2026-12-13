import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeEndpoint } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { Public } from '../../auth/decorators.js';
import { JobsGuard } from '../../jobs/job-auth.js';
import { BookingsService } from '../bookings/bookings.service.js';
import { CalendarFeedsService } from '../ical/calendar-feeds.service.js';

export class StaysExpiryJobDto {
  @IsOptional()
  @IsString()
  now?: string;
}

export class StaysDailyJobDto {
  @IsOptional()
  @IsString()
  today?: string;
}

@Public()
@UseGuards(JobsGuard)
@Controller('internal/jobs')
export class StaysJobsController {
  constructor(
    private readonly bookings: BookingsService,
    private readonly calendarFeeds: CalendarFeedsService,
  ) {}

  @Post('stays-expiry')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async expiry(@Body() body?: StaysExpiryJobDto) {
    const now = body?.now ? new Date(body.now) : new Date();
    return { data: await this.bookings.expireAll(now) };
  }

  @Post('stays-daily')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async daily(@Body() body?: StaysDailyJobDto) {
    return { data: await this.bookings.dailyAll(body?.today) };
  }

  @Post('calendar-sync')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async calendarSync(@Body() body?: StaysExpiryJobDto) {
    const now = body?.now ? new Date(body.now) : new Date();
    return { data: await this.calendarFeeds.syncDue(now) };
  }
}
