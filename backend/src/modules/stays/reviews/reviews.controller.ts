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
import { ok } from '../../../common/http/response.js';
import { PlatformAdminOnly, RequirePermission } from '../../auth/decorators.js';
import {
  KeepReviewDto,
  ListReviewReportsQueryDto,
  RemoveReviewDto,
  ReplyReviewDto,
  ReportReviewDto,
} from './reviews.dto.js';
import { ReviewsService } from './reviews.service.js';

@ApiTags('Short Stays - Reviews')
@ApiBearerAuth()
@Controller('host/reviews')
export class HostReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Put(':id/reply')
  @RequirePermission('listings:update')
  async reply(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReplyReviewDto) {
    return ok(await this.reviews.reply(id, dto));
  }

  @Post(':id/report')
  @HttpCode(200)
  @RequirePermission('listings:update')
  async report(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReportReviewDto) {
    return ok(await this.reviews.report(id, dto));
  }
}

@ApiTags('Platform - Review Reports')
@ApiBearerAuth()
@PlatformAdminOnly()
@Controller('platform/review-reports')
export class PlatformReviewReportsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get()
  async list(@Query() q: ListReviewReportsQueryDto) {
    return this.reviews.listPlatformReports(q);
  }

  @Post(':id/remove')
  @HttpCode(200)
  async remove(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RemoveReviewDto) {
    return ok(await this.reviews.removeReportedReview(id, dto.reason));
  }

  @Post(':id/keep')
  @HttpCode(200)
  async keep(@Param('id', ParseUUIDPipe) id: string, @Body() dto: KeepReviewDto) {
    return ok(await this.reviews.keepReportedReview(id, dto.note));
  }
}
