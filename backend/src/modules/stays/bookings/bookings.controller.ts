import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../../auth/decorators.js';
import {
  CalendarQueryDto,
  CancelBookingDto,
  CreateBlockDto,
  CreateHostBookingDto,
  DeclineBookingDto,
  ListBookingsQueryDto,
  QuoteBookingDto,
  WriteOffBalanceDto,
} from './bookings.dto.js';
import { BookingsService } from './bookings.service.js';
import { GuestRegistrationService } from './guest-registration.service.js';
import { GuestRatingsService } from '../reviews/guest-ratings.service.js';
import { RateGuestDto } from '../reviews/reviews.dto.js';

@ApiTags('host-bookings')
@ApiBearerAuth()
@Controller('host')
export class BookingsController {
  constructor(
    private readonly bookings: BookingsService,
    private readonly registration: GuestRegistrationService,
    private readonly guestRatings: GuestRatingsService,
  ) {}

  @Get('bookings')
  @RequirePermission('bookings:view')
  list(@Query() query: ListBookingsQueryDto) {
    return this.bookings.list(query);
  }

  @Get('bookings/calendar')
  @RequirePermission('bookings:view')
  async calendar(@Query() query: CalendarQueryDto) {
    return { data: await this.bookings.calendar(query) };
  }

  /** Prices a new stay — for people who can make bookings (caretakers can't see prices). */
  @Post('bookings/quote')
  @RequirePermission('bookings:create')
  async quote(@Body() dto: QuoteBookingDto) {
    return {
      data: await this.bookings.quoteForApi(dto.listingId, dto.checkIn, dto.checkOut, dto.guests),
    };
  }

  @Post('bookings')
  @RequirePermission('bookings:create')
  async create(@Body() dto: CreateHostBookingDto) {
    return { data: await this.bookings.createByHost(dto) };
  }

  @Get('bookings/:id')
  @RequirePermission('bookings:view')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.bookings.get(id) };
  }

  /** Pre-arrival registration: masked numbers need guests:view; full numbers need guests:update (audited). */
  @Get('bookings/:id/registration')
  @RequirePermission('guests:view')
  async getRegistration(@Param('id', ParseUUIDPipe) id: string, @Query('ids') ids?: string) {
    const mode = ids === 'full' ? 'full' : 'masked';
    return { data: await this.registration.getForStaff(id, mode) };
  }

  /** Private host rating of the guest on this booking (Phase 22, slice 4). */
  @Get('bookings/:id/guest-rating')
  @RequirePermission('guests:view')
  async getGuestRating(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.guestRatings.getForBooking(id) };
  }

  @Put('bookings/:id/guest-rating')
  @RequirePermission('guests:update')
  async rateGuest(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RateGuestDto) {
    return { data: await this.guestRatings.rateBooking(id, dto) };
  }

  /** Pre-arrival ID photo: needs guests:update (audited). */
  @Get('bookings/:id/registration/photos/:personId')
  @RequirePermission('guests:update')
  async getRegistrationPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('personId', ParseUUIDPipe) personId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { upload, data } = await this.registration.getPhotoForStaff(id, personId);
    res.setHeader('Content-Type', upload.contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(data);
  }

  @Post('bookings/:id/accept')
  @HttpCode(200)
  @RequirePermission('bookings:update')
  async accept(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.bookings.accept(id) };
  }

  @Post('bookings/:id/decline')
  @HttpCode(200)
  @RequirePermission('bookings:update')
  async decline(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DeclineBookingDto) {
    return { data: await this.bookings.decline(id, dto.reason) };
  }

  @Post('bookings/:id/check-in')
  @HttpCode(200)
  @RequirePermission('bookings:update')
  async checkIn(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.bookings.checkIn(id) };
  }

  @Post('bookings/:id/check-out')
  @HttpCode(200)
  @RequirePermission('bookings:update')
  async checkOut(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.bookings.checkOut(id) };
  }

  @Post('bookings/:id/write-off')
  @HttpCode(200)
  @RequirePermission('stay-payments:refund')
  async writeOff(@Param('id', ParseUUIDPipe) id: string, @Body() dto: WriteOffBalanceDto) {
    return { data: await this.bookings.writeOff(id, dto) };
  }

  @Post('bookings/:id/no-show')
  @HttpCode(200)
  @RequirePermission('bookings:update')
  async noShow(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.bookings.noShow(id) };
  }

  @Post('bookings/:id/cancel')
  @HttpCode(200)
  @RequirePermission('bookings:cancel')
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelBookingDto) {
    return { data: await this.bookings.cancel(id, dto) };
  }

  @Post('blocks')
  @RequirePermission('bookings:create')
  async block(@Body() dto: CreateBlockDto) {
    return { data: await this.bookings.block(dto) };
  }

  @Delete('blocks/:id')
  @HttpCode(200)
  @RequirePermission('bookings:update')
  async unblock(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.bookings.unblock(id) };
  }
}
