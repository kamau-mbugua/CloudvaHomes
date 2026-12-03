import { Module } from '@nestjs/common';
import { PublicApiController } from './public-api.controller.js';
import { PublicApiService } from './public-api.service.js';

@Module({
  controllers: [PublicApiController],
  providers: [PublicApiService],
})
export class PublicApiModule {}
