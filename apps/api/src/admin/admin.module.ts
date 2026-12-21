import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { AdminController, InvitationAcceptController } from './admin.controller.js';
import { AdminService } from './admin.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [AdminController, InvitationAcceptController],
  providers: [AdminService],
})
export class AdminModule {}
