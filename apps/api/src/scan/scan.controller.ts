import { Body, Controller, ForbiddenException, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { RequestUser } from '../auth/auth.types.js';
import { requireUser } from '../common/request-user.js';
import { ScanService } from './scan.service.js';
import { ResolveScanDto } from './dto/resolve-scan.dto.js';

const SCAN_RESOLVE_ANY_PERMISSIONS = ['products.read', 'warehouses.read'] as const;

@Controller('scan')
@UseGuards(AuthGuard)
export class ScanController {
  constructor(private readonly scan: ScanService) {}

  /**
   * Resolve a scanned QR payload or manual code to a tenant-scoped entity.
   * Read-only. Never executes stock movements.
   * Controller-level guard: requires at least one scan-relevant read permission.
   * Service enforces the specific permission per resolved entity type.
   */
  @Post('resolve')
  resolve(@CurrentUser() user: RequestUser | undefined, @Body() body: ResolveScanDto) {
    const u = requireUser(user);
    const ok = SCAN_RESOLVE_ANY_PERMISSIONS.some((p) => u.permissions.includes(p));
    if (!ok) {
      throw new ForbiddenException({
        error: { code: 'FORBIDDEN', message: 'Missing required permission (products.read or warehouses.read).' },
      });
    }
    return this.scan.resolve(u, body ?? {});
  }
}
