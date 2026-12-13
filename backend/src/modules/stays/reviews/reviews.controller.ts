import { Body, Controller, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ok } from '../../../common/http/response.js';
import { RequirePermission } from '../../auth/decorators.js';
import { ReplyReviewDto } from './reviews.dto.js';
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
}
