import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { AuthTokenService } from './auth-token.service.js';
import { LoginThrottleService } from './login-throttle.service.js';
import { PermissionsGuard } from './permissions.guard.js';
import { SessionRevocationCleanupService } from './session-revocation-cleanup.service.js';

@Module({
  imports: [DatabaseModule, AccessModule],
  controllers: [AuthController],
  providers: [AuthService, AuthTokenService, AuthGuard, PermissionsGuard, LoginThrottleService, SessionRevocationCleanupService],
  exports: [AccessModule, AuthService, AuthTokenService, AuthGuard, PermissionsGuard],
})
export class AuthModule {}
