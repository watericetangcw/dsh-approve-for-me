/**
 * Reviewer output parsing (codex guardian parse_guardian_assessment parity):
 * strict JSON first, then a thin prose-wrapper recovery (first '{' to last
 * '}'), and a hard failure on anything else. Fail-closed semantics: parse
 * failure is a review failure, never an allow.
 *
 * @module dsh-approve-for-me/reviewer/parse
 */

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical'
export type UserAuthorization = 'unknown' | 'low' | 'medium' | 'high'

export interface Assessment {
  riskLevel: RiskLevel
  userAuthorization: UserAuthorization
  outcome: 'allow' | 'deny'
  rationale: string
}

export class AssessmentParseError extends Error {
  constructor(message: string) {
    super(`guardian assessment was not valid JSON: ${message}`)
    this.name = 'AssessmentParseError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Parse the reviewer's final text into a decision. Throws
 * {@link AssessmentParseError} on missing or non-JSON output.
 */
export function parseAssessment(text: string | undefined | null): Assessment {
  if (text === undefined || text === null) throw new AssessmentParseError('review completed without an assessment payload')
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) throw new AssessmentParseError('no JSON object found in output')
    try {
      payload = JSON.parse(text.slice(start, end + 1))
    } catch (cause) {
      throw new AssessmentParseError(cause instanceof Error ? cause.message : String(cause))
    }
  }
  if (!isRecord(payload)) throw new AssessmentParseError('payload is not an object')
  const outcome = payload.outcome
  if (outcome !== 'allow' && outcome !== 'deny') throw new AssessmentParseError('missing or invalid "outcome" field')
  const riskFromPayload = payload.risk_level
  const riskLevel: RiskLevel = riskFromPayload === 'low' || riskFromPayload === 'medium' || riskFromPayload === 'high' || riskFromPayload === 'critical'
    ? riskFromPayload
    : outcome === 'allow' ? 'low' : 'high'
  const authFromPayload = payload.user_authorization
  const userAuthorization: UserAuthorization = authFromPayload === 'unknown' || authFromPayload === 'low' || authFromPayload === 'medium' || authFromPayload === 'high'
    ? authFromPayload
    : 'unknown'
  const rationaleRaw = typeof payload.rationale === 'string' ? payload.rationale.trim() : ''
  const rationale = rationaleRaw.length > 0
    ? rationaleRaw
    : outcome === 'allow'
      ? 'Auto-review returned a low-risk allow decision.'
      : 'Auto-review returned a deny decision without a rationale.'
  return { riskLevel, userAuthorization, outcome, rationale }
}
