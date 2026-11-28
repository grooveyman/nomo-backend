import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Appeal } from './entities';
import { IntelService } from './intel.service';
import { AppealStatusDto, CreateAppealDto } from './shield.dto';

/** The public appeal page: anyone who believes their number was wrongly listed. No sign-in. */
@ApiTags('Public appeals')
@Controller('appeals')
export class AppealsController {
  constructor(
    private readonly intel: IntelService,
    @InjectRepository(Appeal) private readonly appeals: Repository<Appeal>,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Ask for a number to be reviewed',
    description: 'The number moves to "under review" straight away (no longer auto-blocked) and the appeal appears in the reviewers\' queue.',
  })
  @ApiCreatedResponse({ type: AppealStatusDto })
  @ApiNotFoundResponse({ description: 'The number is not on the fraud list.' })
  async create(@Body() dto: CreateAppealDto): Promise<AppealStatusDto> {
    const a = await this.intel.createAppeal(dto.number, dto.contact, dto.explanation);
    return { id: a.id, status: a.status, decisionReason: a.decisionReason, decidedAt: a.decidedAt, createdAt: a.createdAt };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Check the outcome of an appeal', description: 'Use the id returned when the appeal was made.' })
  @ApiOkResponse({ type: AppealStatusDto })
  @ApiNotFoundResponse()
  async status(@Param('id', ParseUUIDPipe) id: string): Promise<AppealStatusDto> {
    const a = await this.appeals.findOne({ where: { id } });
    if (!a) throw new NotFoundException('Appeal not found');
    return { id: a.id, status: a.status, decisionReason: a.decisionReason, decidedAt: a.decidedAt, createdAt: a.createdAt };
  }
}
