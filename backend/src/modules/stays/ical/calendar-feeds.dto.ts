import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { CalendarChannel } from '../../../generated/prisma/client.js';

export const CALENDAR_CHANNELS: readonly CalendarChannel[] = [
  'AIRBNB',
  'BOOKING_COM',
  'VRBO',
  'OTHER',
] as const;

export class CreateCalendarFeedDto {
  @ApiProperty({ enum: CALENDAR_CHANNELS, example: 'AIRBNB' })
  @IsIn(CALENDAR_CHANNELS, { message: 'Choose Airbnb, Booking.com, Vrbo or Other' })
  channel!: CalendarChannel;

  @ApiProperty({ example: 'https://www.airbnb.com/calendar/ical/12345.ics?s=secret' })
  @IsString({ message: 'Enter a calendar link' })
  url!: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60, { message: 'Label must be 60 characters or fewer' })
  label?: string | null;
}

export class UpdateCalendarFeedDto {
  @ApiPropertyOptional({ enum: CALENDAR_CHANNELS })
  @IsOptional()
  @IsIn(CALENDAR_CHANNELS, { message: 'Choose Airbnb, Booking.com, Vrbo or Other' })
  channel?: CalendarChannel;

  @ApiPropertyOptional({ example: 'https://www.airbnb.com/calendar/ical/12345.ics?s=secret' })
  @IsOptional()
  @IsString({ message: 'Enter a calendar link' })
  url?: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60, { message: 'Label must be 60 characters or fewer' })
  label?: string | null;
}
