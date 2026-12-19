import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { SupplyChainController } from './supply-chain.controller.js';
import { SupplyChainService } from './supply-chain.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [SupplyChainController],
  providers: [SupplyChainService],
})
export class SupplyChainModule {}
