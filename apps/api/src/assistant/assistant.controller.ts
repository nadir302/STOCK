import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { Permissions } from '../auth/permissions.decorator.js';
import { PermissionsGuard } from '../auth/permissions.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { RequestUser } from '../auth/auth.types.js';
import { requireUser } from '../common/request-user.js';
import { AssistantService } from './assistant.service.js';
import { AssistantChatDto } from './dto/assistant-chat.dto.js';

@Controller('assistant')
@UseGuards(AuthGuard, PermissionsGuard)
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Get('status')
  @Permissions('reports.read')
  status() {
    return this.assistant.status();
  }

  @Post('chat')
  @Permissions('reports.read')
  chat(@CurrentUser() user: RequestUser | undefined, @Body() body: AssistantChatDto) {
    return this.assistant.chat(requireUser(user), body ?? ({} as any));
  }
}
