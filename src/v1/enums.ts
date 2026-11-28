/** Exact enum strings from the Demo Build Specification, Part A3 and A5. */

export const PROVIDERS = ['MTN', 'TELECEL', 'AIRTELTIGO'] as const;
export const LANGUAGES = ['en', 'tw', 'ee', 'gaa', 'ha'] as const;
export const LEVELS = ['LOW', 'MEDIUM', 'HIGH'] as const;
export const CHAIN_ITEMS = [
  'BAIT_FAKE_ALERT',
  'BAIT_SMISHING',
  'CALLER_UNFAMILIAR',
  'CALLER_HIDDEN',
  'CALLER_LINKED_BAIT',
  'CALLER_REPORTED',
  'ACTION_MENU_DURING_CALL',
  'ACTION_AUTH_AFTER_CALL',
  'ACTION_AUTH_DURING_CALL',
] as const;
export const MODIFIERS = ['MOD_FAMILIAR', 'MOD_USER_STARTED'] as const;
/** Fixed order used to build signatures (Part A4). */
export const SIGNATURE_ORDER = [...CHAIN_ITEMS.slice(0, 6), 'ACTION_MENU_DURING_CALL', 'ACTION_AUTH_AFTER_CALL', 'ACTION_AUTH_DURING_CALL', ...MODIFIERS];
export const NUMBER_STATUSES = ['REPORTED', 'CONFIRMED', 'UNDER_REVIEW', 'CLEARED'] as const;
export const REPORT_SOURCES = ['USER_CONFIRMED', 'KEPT_BLOCKED', 'MANUAL'] as const;
export const REPORT_REASONS = ['AUTO_DETECTED', 'FAKE_ALERT', 'ASKED_CODE_OR_PIN', 'FAKE_PRIZE_OR_LOAN', 'POSED_AS_PROVIDER', 'OTHER'] as const;
export const OUTCOMES = ['REAL_SCAM', 'FALSE_ALARM', 'MISSED_SCAM', 'LIKELY_HONEST'] as const;
export const LABEL_SOURCES = [
  'USER_YES_SCAM',
  'USER_KNOW_PERSON',
  'USER_NOT_SCAM_WARNING',
  'KEPT_BLOCK_24H',
  'I_WAS_SCAMMED',
  'WARNING_DISMISSED',
] as const;
export const CORRECTION_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export const TACTIC_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export const CANDIDATE_STATUSES = ['OPEN', 'APPROVED', 'REJECTED'] as const;
export const APPEAL_STATUSES = ['OPEN', 'UPHELD', 'REJECTED'] as const;
export const ROLES = ['ADMIN', 'REVIEWER', 'PARTNER'] as const;
export const START_CHANNELS = ['SMS', 'CALL', 'WHATSAPP', 'SOCIAL_MEDIA', 'EMAIL', 'IN_PERSON'] as const;
export const POSED_AS = ['PROVIDER_STAFF', 'AGENT', 'RELATIVE_OR_FRIEND', 'EMPLOYER', 'GOVERNMENT', 'BANK', 'MISTAKEN_SENDER', 'OTHER'] as const;
export const CLAIMS = ['PRIZE', 'JOB', 'LOAN', 'REFUND', 'MISTAKEN_TRANSFER', 'ACCOUNT_PROBLEM', 'OTHER'] as const;
export const ASKED_TO = ['SHARE_CODE', 'APPROVE_PROMPT', 'ENTER_PIN', 'SEND_MONEY', 'DIAL_CODE', 'INSTALL_APP', 'GO_TO_AGENT', 'OTHER'] as const;
export const SCAM_RESULTS = ['LOST_MONEY', 'NEARLY_LOST', 'NOTICED_IN_TIME'] as const;
export const VOICE_MESSAGES = ['warn_medium', 'stop_after_call', 'explain_high', 'blocked_confirmed'] as const;
export const RESPONSE_ACTIONS = ['VOICE_WARNING', 'FULLSCREEN_WARNING', 'CALL_ENDED', 'STOP_SCREEN', 'REJECTED_CONFIRMED'] as const;
export const CORRECTION_REASONS = ['MISSED_SCAM', 'FALSE_ALARM_HIGH', 'FALSE_ALARM_MEDIUM'] as const;
export const CANDIDATE_SOURCES = ['TACTIC_REPORTS', 'MISSED_SCAM'] as const;
export const HAPPENED_TO = ['ME', 'SOMEONE_I_KNOW'] as const;

export type Provider = (typeof PROVIDERS)[number];
export type Level = (typeof LEVELS)[number];
export type NumberStatus = (typeof NUMBER_STATUSES)[number];
export type Role = (typeof ROLES)[number];
export type Outcome = (typeof OUTCOMES)[number];
export type CorrectionReason = (typeof CORRECTION_REASONS)[number];
