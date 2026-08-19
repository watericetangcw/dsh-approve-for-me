/**
 * Answerer routing: pure decision logic mapping (mode, assessment/failure) to
 * either a claimed approval outcome or a pass-through to the next answerer
 * (the human). Kept dependency-free so tests cover the whole matrix.
 *
 * @module dsh-approve-for-me/answerer
 */

import { effectivePermissionPreset } from '@deepseek-ai/dsh-permission-presets'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'

/** Preset table keys this bundle adds (see cordis.patch.yml). */
export const PRESET_ACCEPT = 'approve-for-me-accept'
export const PRESET_REFUSE = 'approve-for-me-refuse'

export type ReviewMode = 'accept' | 'refuse'

/** Map a session's last selected preset name to a review mode, if any. */
export function resolveMode(preset: string | undefined): ReviewMode | undefined {
  if (preset === PRESET_ACCEPT) return 'accept'
  if (preset === PRESET_REFUSE) return 'refuse'
  return undefined
}

/** Read the preset a session currently has selected (pure log fold). */
export function modeOfSession(events: readonly { type: string; data?: unknown }[]): ReviewMode | undefined {
  return resolveMode(effectivePermissionPreset(events as never))
}

/** Review outcome categories fed into the decision matrix. */
export type ReviewResult = 'allow' | 'deny' | 'failure' | 'unconfigured' | 'aborted'

export type AnswererDecision =
  | { kind: 'claim'; outcome: ApprovalOutcome }
  | { kind: 'pass' }

/**
 * The decision matrix:
 * - non-approve-for-me sessions and unconfigured reviewers pass through;
 * - allow always claims `allowed-once`;
 * - deny/failure claim `rejected` in Accept & Refuse, pass through in
 *   Accept Only (the user decides);
 * - abort claims `cancelled`.
 */
export function decide(mode: ReviewMode | undefined, result: ReviewResult): AnswererDecision {
  if (mode === undefined) return { kind: 'pass' }
  if (result === 'unconfigured') return { kind: 'pass' }
  if (result === 'aborted') return { kind: 'claim', outcome: 'cancelled' }
  if (result === 'allow') return { kind: 'claim', outcome: 'allowed-once' }
  return mode === 'refuse' ? { kind: 'claim', outcome: 'rejected' } : { kind: 'pass' }
}
