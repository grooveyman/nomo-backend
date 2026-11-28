import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export const SCAM_TYPES = [
  'reversal_scam',
  'rtp_abuse',
  'pin_phishing',
  'impersonation',
  'prize_scam',
  'unblock_fee',
  'other',
];

export class ReportDto {
  /** Must be true: nothing is stored without the customer's consent. */
  @IsBoolean() consent: boolean;
  @IsIn(SCAM_TYPES) scamType: string;
  @IsOptional() @IsIn(['call', 'sms', 'whatsapp', 'social', 'in_person', 'app', 'ussd', 'other']) channel?: string;
  /** The scammer's number (not the reporter's). */
  @IsOptional() @IsString() @MaxLength(32) scammerNumber?: string;
  @IsOptional() @IsString() @MaxLength(64) scammerWallet?: string;
  /** What the scammer said or sent; phone numbers are scrubbed before storage. */
  @IsOptional() @IsString() @MaxLength(1000) message?: string;
  /** Used only as a one-way hash, to count independent reporters. */
  @IsOptional() @IsString() @MaxLength(32) reporterNumber?: string;
  @IsOptional() @IsUUID() decisionId?: string;
}

export class FeedbackDto {
  @IsUUID() decisionId: string;
  @IsIn(['false_alarm', 'was_scam']) verdict: 'false_alarm' | 'was_scam';
}

export class PreferenceDto {
  @IsString() @MaxLength(32) msisdn: string;
  @IsBoolean() blockOptIn: boolean;
}

export class WatchDto {
  @IsIn(['number', 'wallet']) kind: 'number' | 'wallet';
  @IsString() @MaxLength(64) value: string;
  @IsIn(['flagged', 'blocked', 'cleared']) level: 'flagged' | 'blocked' | 'cleared';
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
