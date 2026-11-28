import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../security/guards/jwt-auth.guard.js';
import { type AuthenticatedRequest } from '../../security/interfaces/authenticated-request.interface.js';
import { BoardMembersService } from './board-members.service.js';
import { AddBoardMemberDto } from './add-board-member.dto.js';
import { UpdateBoardMemberDto } from './update-board-member.dto.js';

const uuidPipe = () => new ParseUUIDPipe({ version: '4' });

@Controller('boards/:id/members')
@UseGuards(JwtAuthGuard)
export class BoardMembersController {
  constructor(private readonly members: BoardMembersService) {}

  @Get()
  list(@Req() req: AuthenticatedRequest, @Param('id', uuidPipe()) id: string) {
    return this.members.list(req.user.sub, id);
  }

  @Post()
  add(
    @Req() req: AuthenticatedRequest,
    @Param('id', uuidPipe()) id: string,
    @Body() dto: AddBoardMemberDto,
  ) {
    return this.members.add(req.user.sub, id, dto.email, dto.role);
  }

  @Patch(':userId')
  updateRole(
    @Req() req: AuthenticatedRequest,
    @Param('id', uuidPipe()) id: string,
    @Param('userId', uuidPipe()) userId: string,
    @Body() dto: UpdateBoardMemberDto,
  ) {
    return this.members.updateRole(req.user.sub, id, userId, dto.role);
  }

  @Delete(':userId')
  remove(
    @Req() req: AuthenticatedRequest,
    @Param('id', uuidPipe()) id: string,
    @Param('userId', uuidPipe()) userId: string,
  ) {
    return this.members.remove(req.user.sub, id, userId);
  }
}
