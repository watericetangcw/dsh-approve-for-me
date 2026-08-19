/**
 * dsh-approve-for-me host plugin.
 *
 * One `approval/request` waterfall listener registered BEFORE the browser
 * answerer (composition order: this bundle sits between dsh-base and
 * dsh-web-app). While the requesting session's selected permission preset is
 * one of the two Approve For Me modes, the listener reviews the ask with the
 * configured reviewer model and claims it; otherwise it passes through
 * untouched.
 *
 * @module dsh-approve-for-me
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { installSettingsSection } from '@deepseek-ai/dsh-settings'
import type { CommandId } from '@deepseek-ai/dsh-commands'
import type { ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import { decide, modeOfSession, type AnswererDecision } from './answerer'
import { REVIEWER_SETTINGS_NAMESPACE, REVIEWER_SETTINGS_SCHEMA, toSelection, type ReviewerSettings } from './settings'
import { buildPolicyPrompt, buildReviewUserPrompt } from './reviewer/prompt'
import { reviewRequest, ReviewFailure } from './reviewer/review'
import type { Assessment } from './reviewer/parse'
import { buildTranscript, findToolCallArguments } from './reviewer/transcript'
import { buildReviewArgs, encodeReviewArgs, REVIEW_COMMAND_NAME, type ReviewDecision, type ReviewVerdict } from './review/decision'

export const name = 'approve-for-me'

export interface Config {
  timeoutMs?: number
  maxTranscriptBytes?: number
  maxEntryBytes?: number
  maxToolArgsBytes?: number
}

export const Config = z.object({
  timeoutMs: z.number().default(90000),
  maxTranscriptBytes: z.number().default(48000),
  maxEntryBytes: z.number().default(4000),
  maxToolArgsBytes: z.number().default(16000),
})

export function apply(ctx: Context, config: Config) {
  const timeoutMs = config?.timeoutMs ?? 90000
  const maxTranscriptBytes = config?.maxTranscriptBytes ?? 48000
  const maxEntryBytes = config?.maxEntryBytes ?? 4000
  const maxToolArgsBytes = config?.maxToolArgsBytes ?? 16000

  // Live settings source; without a settings provider the empty base stays.
  let source: () => ReviewerSettings = () => ({})
  if (ctx.get('settings') !== undefined) {
    installSettingsSection(ctx, REVIEWER_SETTINGS_NAMESPACE, REVIEWER_SETTINGS_SCHEMA, {}, {
      setSource: (current) => {
        source = current
      },
      onChange: () => {},
    })
  }

  const warnedSessions = new WeakSet<object>()

  const log = (message: string) => ctx.logger.info(`[approve-for-me] ${message}`)

  /**
   * Append the durable review record for one decision. The record is a
   * KNOWN log-only `command/run` event (a plugin-specific type would make
   * persisted sessions refuse to reload) that the client renders as a chat
   * row. Failures here never change the decision — presentation only.
   */
  const recordReview = (
    req: ApprovalRequest,
    mode: 'accept' | 'refuse',
    decision: ReviewDecision,
    verdict: ReviewVerdict,
    assessment?: Assessment,
    failureReason?: string,
  ) => {
    const session = req.agent?.session
    if (session === undefined) return
    try {
      session.append('command/run', {
        commandId: randomUUID() as unknown as CommandId,
        name: REVIEW_COMMAND_NAME,
        args: encodeReviewArgs(buildReviewArgs({
          mode,
          decision,
          verdict,
          toolName: req.toolName,
          ...typeof req.callId === 'string' ? { callId: req.callId } : {},
          assessment,
          failureReason,
        })),
        source: { kind: 'user' },
      })
    } catch (error) {
      ctx.logger.warn(`[approve-for-me] failed to record the review row for "${req.toolName}": ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  ctx.on('approval/request', async (req: ApprovalRequest, next) => {
    const session = req.agent?.session
    const events = session?.events ?? []
    const mode = modeOfSession(events as never)
    if (mode === undefined) return next()
    if (req.signal?.aborted) return 'cancelled' as const

    const selection = toSelection(source())
    const llm = ctx.get('llm')
    if (selection === undefined || llm === undefined) {
      if (session !== undefined && !warnedSessions.has(session)) {
        warnedSessions.add(session)
        ctx.logger.warn(`[approve-for-me] reviewer model is not configured (settings "approve-for-me"); falling back to manual approval for session "${String(session.id ?? '')}"`)
      }
      return next()
    }

    try {
      const transcript = buildTranscript(events as never, { maxBytes: maxTranscriptBytes, maxEntryBytes, maxToolArgsBytes })
      const plannedAction = findToolCallArguments(events as never, req.callId, maxToolArgsBytes)
      const system = buildPolicyPrompt()
      const userText = buildReviewUserPrompt({
        cwd: (session?.header as { cwd?: string } | undefined)?.cwd,
        sessionId: typeof session?.id === 'string' ? session.id : undefined,
        transcript,
        toolName: req.toolName,
        reason: req.reason,
        plannedAction,
      })
      const assessment = await reviewRequest({
        llm: llm as never,
        selection,
        system,
        userText,
        signal: req.signal,
        timeoutMs,
      })
      const decision = decide(mode, assessment.outcome)
      if (decision.kind === 'claim') {
        const reviewDecision: ReviewDecision = decision.outcome === 'allowed-once' ? 'approved' : 'rejected'
        const verdict: ReviewVerdict = assessment.outcome === 'allow' ? 'allow' : 'deny'
        recordReview(req, mode, reviewDecision, verdict, assessment)
        log(`reviewed "${req.toolName}": ${assessment.outcome} (risk=${assessment.riskLevel}, authorization=${assessment.userAuthorization}) → ${decision.outcome}; rationale: ${assessment.rationale}`)
        return decision.outcome
      }
      recordReview(req, mode, 'escalated', 'deny', assessment)
      log(`reviewed "${req.toolName}": ${assessment.outcome} → passed to the user (Accept Only mode)`)
      return next()
    } catch (error) {
      if (req.signal?.aborted) return 'cancelled' as const
      const reason = error instanceof ReviewFailure ? error.message : error instanceof Error ? error.message : String(error)
      const decision = decide(mode, 'failure')
      if (decision.kind === 'claim') {
        recordReview(req, mode, 'rejected', 'failure', undefined, reason)
        ctx.logger.warn(`[approve-for-me] ${reason}; failing closed with "${decision.outcome}"`)
        return decision.outcome
      }
      recordReview(req, mode, 'escalated', 'failure', undefined, reason)
      ctx.logger.warn(`[approve-for-me] ${reason}; passing to the user (Accept Only mode)`)
      return next()
    }
  })
}

export { decide, modeOfSession, resolveMode, PRESET_ACCEPT, PRESET_REFUSE } from './answerer'
export { buildPolicyPrompt, buildReviewUserPrompt, DEFAULT_TENANT_POLICY, OUTPUT_CONTRACT, POLICY_TEMPLATE } from './reviewer/prompt'
export { buildTranscript, findToolCallArguments, byteLength, cutBytes, textOfContent } from './reviewer/transcript'
export { parseAssessment, AssessmentParseError, type Assessment, type RiskLevel, type UserAuthorization } from './reviewer/parse'
export { reviewRequest, ReviewFailure, type ReviewerSelection, type ReviewInput } from './reviewer/review'
export { REVIEW_COMMAND_NAME, buildReviewArgs, encodeReviewArgs, parseReviewArgs, findMatchingReview, decisionTone, type ReviewArgs, type ReviewDecision, type ReviewVerdict, type DecisionTone } from './review/decision'
export { REVIEWER_SETTINGS_NAMESPACE, REVIEWER_SETTINGS_SCHEMA, toSelection, type ReviewerSettings } from './settings'
