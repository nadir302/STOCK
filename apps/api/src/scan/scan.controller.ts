import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { PermissionsGuard } from '../auth/permissions.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { RequestUser } from '../auth/auth.types.js';
import { requireUser } from '../common/request-user.js';
import { ScanService } from './scan.service.js';
import { ResolveScanDto } from './dto/resolve-scan.dto.js';

@Controller('scan')
@UseGuards(AuthGuard)
export class ScanController {
  constructor(private readonly scan: ScanService) {}

  /**
   * Resolve a scanned QR payload or manual code to a tenant-scoped entity.
   * Read-only. Never executes stock movements.
   */
  @Post('resolve')
  resolve(@CurrentUser() user: RequestUser | undefined, @Body() body: ResolveScanDto) {
    return this.scan.resolve(requireUser(user), body ?? {});
  }
}
