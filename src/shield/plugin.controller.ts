import { Body, Controller, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { PluginGuard } from '../common/guards';
import { PluginService } from './plugin.service';

/**
 * Called by the networks (MTN, Telecel, AT) at key moments.
 *
 *   POST /plugin                 hook name in the body (hook / event / type)
 *   POST /plugin/:hook           e.g. /plugin/payment.authorize
 *   ?network=MTN                 optional, if the network is not in the body
 *
 * Answers: { decision: allow | warn | delay | reject, message?, delayMinutes?, reasons, score }
 */
@Controller('plugin')
@UseGuards(PluginGuard)
export class PluginController {
  constructor(private readonly plugin: PluginService) {}

  @Post()
  @HttpCode(200)
  handleAny(@Body() body: Record<string, any>, @Query('network') network?: string) {
    return this.plugin.handle(undefined, body ?? {}, network);
  }

  @Post(':hook')
  @HttpCode(200)
  handleHook(@Param('hook') hook: string, @Body() body: Record<string, any>, @Query('network') network?: string) {
    return this.plugin.handle(hook, body ?? {}, network);
  }
}
