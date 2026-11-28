import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JwtAuthGuard, Roles } from '../v1/auth';
import { PageQuery } from '../v1/dto';
import { Decision } from './entities';

class NetworkDecisionDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 'payment.authorize' }) hook: string;
  @ApiPropertyOptional({ example: 'mtn', nullable: true, type: String }) network: string | null;
  @ApiProperty({ enum: ['allow', 'warn', 'delay', 'reject'] }) action: string;
  @ApiProperty({ example: 100 }) score: number;
  @ApiProperty({ type: String, isArray: true, example: ['+20 on a call with someone they have no history with', '+25 payee is on a SIM registered 0.4 days ago'] })
  reasons: string[];
  @ApiPropertyOptional({ nullable: true, type: Number }) amount: number | null;
  @ApiPropertyOptional({ nullable: true, type: String }) outcome: string | null;
  @ApiProperty({ format: 'date-time' }) created_at: Date;
}

class NetworkDecisionPageDto {
  @ApiProperty({ type: NetworkDecisionDto, isArray: true }) items: NetworkDecisionDto[];
  @ApiProperty() total: number;
}

/** (added) Read-only view of the answers the network plug-in gave in the sandbox. */
@ApiTags('Network plug-in (sandbox)')
@ApiBearerAuth('jwt')
@Controller('v1/network')
@UseGuards(JwtAuthGuard)
@Roles('ADMIN', 'REVIEWER')
export class NetworkController {
  constructor(@InjectRepository(Decision) private readonly decisions: Repository<Decision>) {}

  @Get('decisions')
  @ApiOperation({
    summary: 'Recent answers given to MTN / Telecel / AT',
    description: 'Each plug-in decision with its score and every reason, newest first. Customer numbers are pseudonymised and not returned.',
  })
  @ApiOkResponse({ type: NetworkDecisionPageDto })
  async list(@Query() q: PageQuery) {
    const page = q.page ?? 1;
    const size = q.page_size ?? 50;
    const [rows, total] = await this.decisions.findAndCount({ order: { createdAt: 'DESC' }, skip: (page - 1) * size, take: size });
    return {
      items: rows.map((d) => ({
        id: d.id,
        hook: d.hook,
        network: d.network,
        action: d.action,
        score: d.score,
        reasons: d.reasons,
        amount: d.amount,
        outcome: d.outcome,
        created_at: d.createdAt,
      })),
      total,
    };
  }
}
