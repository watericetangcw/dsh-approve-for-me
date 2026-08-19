/**
 * Review decision records: the payload the reviewer answerer appends to the
 * session log after each assessment, plus the pure browser-safe helpers the
 * client uses to parse and match them.
 *
 * Channel choice: the record rides a KNOWN `command/run` event (name
 * `approve-for-me-review`, payload in `args`). A plugin-specific event type
 * would be unknown to the harness build's `KNOWN_SESSION_EVENT_TYPES`, and
 * the persistence reader refuses such logs on reload (the `ignorable`
 * envelope marker has no append path in this harness version) — it would
 * brick the session. `command/run` is a known log-only event, never enters
 * the model surface (`buildTranscript` skips it), persists safely, and the
 * chat folds a bare run (no `command/done`) into a command node rendered
 * through the keyed `conversation.chat.commandview` seat, which is currently
 * unoccupied — a purely additive plugin row.
 *
 * @module dsh-approve-for-me/review/decision
 */

import type { ReviewMode } from '../answerer'
import type { RiskLevel, UserAuthorization } from '../reviewer/parse'

/** The command name the chat dispatches on (our row's `commandview` key). */
export const REVIEW_COMMAND_NAME = 'approve-for-me-review'

/** What happened to the request, as shown to the user. */
export type ReviewDecision = 'approved' | 'rejected' | 'escalated'

/** Where the decision came from (the reviewer verdict before the matrix). */
export type ReviewVerdict = 'allow' | 'deny' | 'failure'

/** Wire payload carried in the `command/run.args` JSON string. */
export interface ReviewArgs {
  /** Payload version; bump to invalidate old rows on parse. */
  v: 1
  toolName: string
  /** The exact tool call being decided, when the asker had one. */
  callId?: string
  mode: ReviewMode
  decision: ReviewDecision
  verdict: ReviewVerdict
  riskLevel?: RiskLevel
  userAuthorization?: UserAuthorization
  rationale: string
}

export interface ReviewArgsInput {
  mode: ReviewMode
  decision: ReviewDecision
  verdict: ReviewVerdict
  toolName: string
  callId?: string
  /** Assessment fields from a successful reviewer call. */
  assessment?: {
    riskLevel: RiskLevel
    userAuthorization: UserAuthorization
    rationale: string
  }
  /** Failure text for review errors (fail-closed paths). */
  failureReason?: string
}

/** Assemble the wire payload from a decision outcome. */
export function buildReviewArgs(input: ReviewArgsInput): ReviewArgs {
  return {
    v: 1,
    toolName: input.toolName,
    ...input.callId === undefined ? {} : { callId: input.callId },
    mode: input.mode,
    decision: input.decision,
    verdict: input.verdict,
    ...input.assessment === undefined ? {} : {
      riskLevel: input.assessment.riskLevel,
      userAuthorization: input.assessment.userAuthorization,
    },
    rationale: input.assessment?.rationale ?? input.failureReason ?? '',
  }
}

/** Encode one review payload for the `command/run.args` slot. */
export function encodeReviewArgs(args: ReviewArgs): string {
  return JSON.stringify(args)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const DECISIONS: readonly ReviewDecision[] = ['approved', 'rejected', 'escalated']
const VERDICTS: readonly ReviewVerdict[] = ['allow', 'deny', 'failure']
const RISK_LEVELS: readonly RiskLevel[] = ['low', 'medium', 'high', 'critical']
const AUTHORIZATIONS: readonly UserAuthorization[] = ['unknown', 'low', 'medium', 'high']

function isOneOf<T extends string>(value: unknown, set: readonly T[]): value is T {
  return typeof value === 'string' && (set as readonly string[]).includes(value)
}

/** Tolerantly parse a `command/run.args` string back into a review payload. */
export function parseReviewArgs(raw: unknown): ReviewArgs | undefined {
  if (typeof raw !== 'string') return undefined
  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!isRecord(payload)) return undefined
  if (payload.v !== 1) return undefined
  if (typeof payload.toolName !== 'string' || payload.toolName.length === 0) return undefined
  if (!isOneOf(payload.decision, DECISIONS)) return undefined
  if (!isOneOf(payload.verdict, VERDICTS)) return undefined
  if (!isOneOf(payload.mode, ['accept', 'refuse'] as const)) return undefined
  if (typeof payload.rationale !== 'string') return undefined
  if (payload.callId !== undefined && typeof payload.callId !== 'string') return undefined
  if (payload.riskLevel !== undefined && !isOneOf(payload.riskLevel, RISK_LEVELS)) return undefined
  if (payload.userAuthorization !== undefined && !isOneOf(payload.userAuthorization, AUTHORIZATIONS)) return undefined
  return payload as unknown as ReviewArgs
}

/** Minimal structural view of one chat node (browser-safe; no live objects cross this boundary). */
export interface ReviewNodeView {
  data?: {
    name?: unknown
    args?: unknown
  }
}

/** Identity of an approval payload a review can be matched against. */
export interface ReviewMatchTarget {
  callId?: string | null
  toolName?: string | null
}

/**
 * Find the review belonging to one approval payload: exact `callId` match
 * first (latest row wins), then a latest `toolName` fallback for asks
 * without a call id.
 */
export function findMatchingReview(nodes: readonly ReviewNodeView[], target: ReviewMatchTarget): ReviewArgs | undefined {
  const reviews: ReviewArgs[] = []
  for (const node of nodes) {
    if (node.data?.name !== REVIEW_COMMAND_NAME) continue
    const args = parseReviewArgs(node.data.args)
    if (args === undefined) continue
    reviews.push(args)
  }
  if (reviews.length === 0) return undefined
  const callId = target.callId
  if (typeof callId === 'string' && callId.length > 0) {
    for (let index = reviews.length - 1; index >= 0; index -= 1) {
      if (reviews[index].callId === callId) return reviews[index]
    }
    return undefined
  }
  const toolName = target.toolName
  if (typeof toolName === 'string' && toolName.length > 0) {
    for (let index = reviews.length - 1; index >= 0; index -= 1) {
      if (reviews[index].toolName === toolName) return reviews[index]
    }
  }
  return undefined
}

/** Presentation tone for one review: green for approvals, red/amber for rejections and escalations. */
export type DecisionTone = 'ok' | 'danger' | 'warn'

export function decisionTone(review: Pick<ReviewArgs, 'decision' | 'riskLevel'>): DecisionTone {
  if (review.decision === 'approved') return 'ok'
  if (review.decision === 'rejected') return 'danger'
  return review.riskLevel === 'low' ? 'warn' : 'danger'
}
