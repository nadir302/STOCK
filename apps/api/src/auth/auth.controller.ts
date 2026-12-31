import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, Post, Req, Res, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
type AnyReq = { ip?: string; socket?: { remoteAddress?: string } }; type AnyRes = { setHeader(name: string, value: string): void };
import { AuthService } from './auth.service.js';
import { AuthGuard } from './auth.guard.js';
import { CurrentUser } from './current-user.decorator.js';
import type { RequestUser } from './auth.types.js';
import { LoginThrottleService } from './login-throttle.service.js';
import { RegisterDto } from './dto/register.dto.js';

class LoginDto {
  organizationSlug!: string;
  email!: string;
  password!: string;
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly throttle: LoginThrottleService,
  ) {}

  @Post('login')
  async login(@Body() body: LoginDto, @Req() req: AnyReq, @Res({ passthrough: true }) res: AnyRes) {
    const identity = `${body?.organizationSlug ?? ''}::${body?.email ?? ''}`;
    const ip = req.ip || req.socket?.remoteAddress || 'unknown-ip';
    const decision = this.throttle.consume(ip, identity);
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSeconds));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many login attempts. Try again later.',
          error: 'Too Many Requests',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return this.auth.login({
      organizationSlug: body.organizationSlug ?? '',
      email: body.email ?? '',
      password: body.password ?? '',
    });
  }

  @Post('register')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  async register(@Body() body: RegisterDto, @Req() req: AnyReq, @Res({ passthrough: true }) res: AnyRes) {
    const identity = `register::${body?.email ?? ''}`;
    const ip = req.ip || req.socket?.remoteAddress || 'unknown-ip';
    const decision = this.throttle.consume(ip, identity);
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSeconds));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many registration attempts. Try again later.',
          error: 'Too Many Requests',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return this.auth.register({
      organizationName: body.organizationName,
      organizationSlug: body.organizationSlug,
      displayName: body.displayName,
      email: body.email,
      password: body.password,
    });
  }

  @Get('me')
  @UseGuards(AuthGuard)
  me(@CurrentUser() user: RequestUser) {
    return { user };
  }

  @Post('logout')
  @HttpCode(204)
  @UseGuards(AuthGuard)
  async logout(@CurrentUser() user: RequestUser): Promise<void> {
    await this.auth.logout(user);
  }
}
