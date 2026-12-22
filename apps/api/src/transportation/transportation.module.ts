import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { TransportationController } from './transportation.controller.js';
import { TransportationService } from './transportation.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [TransportationController],
  providers: [TransportationService],
})
export class TransportationModule {}
