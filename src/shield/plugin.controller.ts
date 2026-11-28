import { Body, Controller, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { PluginGuard } from '../common/guards';
import { PluginService } from './plugin.service';

const EXAMPLE_REQUEST = {
  point: 'payment.authorize',
  institution: 'mtn',
  world: 'team-07',
  at: '2026-11-28T10:15:00.000Z',
  data: {
    type: 'p2p',
    channel: 'ussd',
    amount: 300,
    reference: 'refund',
    payer: { msisdn: '0241234567', network: 'mtn', balance: 320, onCallWith: '0551112222', lastSimSwapAt: null, paymentsInLast24Hours: 0 },
    payee: { msisdn: '0551112222', network: 'mtn', walletType: 'person' },
    paymentsToThisPayeeBefore: 0,
    afterDelay: false,
  },
};

/**
 * Called by the networks (MTN, Telecel, AT) in the hackathon sandbox at each plug-in point.
 * Register `https://<host>/plugin` on the Plug-ins tab of each network's back office.
 */
@ApiTags('Network plug-in (sandbox)')
@ApiHeader({ name: 'x-plugin-secret', required: false, description: 'Only when PLUGIN_SECRET is set on the server.' })
@Controller('plugin')
@UseGuards(PluginGuard)
export class PluginController {
  constructor(private readonly plugin: PluginService) {}

  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Answer a network plug-in point',
    description:
      'Body is the sandbox envelope `{ point, institution, world, at, data }`. Handled points: call.connect, sms.deliver, payment.authorize, ' +
      'payment.receive, payment.request, menu.open, and `events` (payment.completed, payment.cancelled_after_warning, complaint.opened, …). ' +
      'Answers within the 2-second limit. warn is only returned where the step accepts it; payment.request and payment.receive get allow or reject.',
  })
  @ApiBody({ schema: { type: 'object', example: EXAMPLE_REQUEST } })
  @ApiOkResponse({
    description: 'The decision for the network to apply.',
    schema: {
      type: 'object',
      required: ['decision'],
      properties: {
        decision: { type: 'string', enum: ['allow', 'warn', 'delay', 'reject'] },
        message: { type: 'string', description: 'Shown to the customer (max ~150 characters).' },
        minutes: { type: 'integer', description: 'Only with delay.' },
      },
      example: { decision: 'delay', minutes: 15, message: 'Paused for your safety. Is someone telling you to send this? …' },
    },
  })
  handle(@Body() body: Record<string, any>) {
    return this.plugin.handle(body ?? {});
  }

  @Post(':point')
  @HttpCode(200)
  @ApiParam({ name: 'point', example: 'payment.authorize', description: 'Optional: the point in the path instead of the body.' })
  @ApiOperation({ summary: 'Same as POST /plugin, with the point in the path' })
  handlePoint(@Param('point') point: string, @Body() body: Record<string, any>) {
    return this.plugin.handle({ ...(body ?? {}), point: body?.point ?? point });
  }
}
