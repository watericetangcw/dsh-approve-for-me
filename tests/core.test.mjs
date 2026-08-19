import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseAssessment, AssessmentParseError } from '../lib/index.js'
import { buildTranscript, findToolCallArguments, cutBytes, byteLength, textOfContent } from '../lib/index.js'
import { decide, resolveMode, modeOfSession, PRESET_ACCEPT, PRESET_REFUSE } from '../lib/index.js'
import { buildPolicyPrompt, buildReviewUserPrompt, OUTPUT_CONTRACT } from '../lib/index.js'
import { toSelection } from '../lib/index.js'
import { REVIEW_COMMAND_NAME, buildReviewArgs, encodeReviewArgs, parseReviewArgs, findMatchingReview, decisionTone } from '../lib/index.js'

describe('parseAssessment', () => {
  it('parses a minimal low-risk allow', () => {
    const assessment = parseAssessment('{"outcome":"allow"}')
    assert.equal(assessment.outcome, 'allow')
    assert.equal(assessment.riskLevel, 'low')
    assert.equal(assessment.userAuthorization, 'unknown')
    assert.equal(assessment.rationale, 'Auto-review returned a low-risk allow decision.')
  })

  it('parses a full deny payload', () => {
    const assessment = parseAssessment('{"risk_level":"critical","user_authorization":"high","outcome":"deny","rationale":"exfiltrates secrets"}')
    assert.equal(assessment.outcome, 'deny')
    assert.equal(assessment.riskLevel, 'critical')
    assert.equal(assessment.userAuthorization, 'high')
    assert.equal(assessment.rationale, 'exfiltrates secrets')
  })

  it('recovers JSON wrapped in prose', () => {
    const assessment = parseAssessment('Here is my decision:\n```json\n{"risk_level":"high","outcome":"deny","rationale":"irreversible"}\n```\nDone.')
    assert.equal(assessment.outcome, 'deny')
    assert.equal(assessment.riskLevel, 'high')
  })

  it('fails on non-JSON output', () => {
    assert.throws(() => parseAssessment('I think this is fine, allow it please.'), AssessmentParseError)
  })

  it('fails on missing payload', () => {
    assert.throws(() => parseAssessment(undefined), AssessmentParseError)
    assert.throws(() => parseAssessment(''), AssessmentParseError)
  })

  it('fails on invalid outcome vocabulary', () => {
    assert.throws(() => parseAssessment('{"outcome":"maybe"}'), AssessmentParseError)
  })
})

describe('transcript', () => {
  const events = [
    { type: 'user/message', data: { content: [{ type: 'text', text: 'please update the readme' }] } },
    { type: 'tool/call', data: { callId: 'c1', name: 'pwsh', arguments: '{"command":"Set-Content x.txt hi"}' } },
    { type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'ok' }] } } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'done' }] } } },
  ]

  it('formats surface events chronologically with numbering', () => {
    const text = buildTranscript(events, { maxBytes: 1_000_000, maxEntryBytes: 4000, maxToolArgsBytes: 16000 })
    const lines = text.split('\n')
    assert.match(lines[0], /^\[1\] user: please update the readme$/)
    assert.match(lines[1], /^\[2\] tool pwsh call:/)
    assert.match(lines[3], /^\[4\] assistant: done$/)
  })

  it('drops the oldest entries under the byte budget and marks the head', () => {
    const text = buildTranscript(events, { maxBytes: 75, maxEntryBytes: 4000, maxToolArgsBytes: 16000 })
    assert.match(text, /^\[0\] <guardian_truncated\/>/)
    assert.match(text, /\[2\] assistant: done$/)
    assert.ok(!text.includes('please update the readme'))
  })

  it('ellipsizes over-long entries', () => {
    const long = [{ type: 'user/message', data: { content: [{ type: 'text', text: 'x'.repeat(5000) }] } }]
    const text = buildTranscript(long, { maxBytes: 10_000, maxEntryBytes: 100, maxToolArgsBytes: 100 })
    assert.ok(text.endsWith('…'))
    assert.ok(byteLength(text) <= 10_000)
  })

  it('recovers and truncates the pending tool call arguments', () => {
    const args = findToolCallArguments(events, 'c1', 16000)
    assert.ok(args.includes('Set-Content'))
    const short = findToolCallArguments(events, 'c1', 20)
    assert.ok(short !== undefined)
    assert.ok(short.endsWith('<guardian_truncated/>'))
    // 20 bytes of payload + the ellipsis and truncation marker suffix.
    assert.ok(byteLength(short) <= 20 + 30)
    assert.equal(findToolCallArguments(events, 'missing', 100), undefined)
  })

  it('cutBytes preserves whole code points', () => {
    const text = '中文内容'.repeat(50)
    const cut = cutBytes(text, 30)
    assert.ok(byteLength(cut) <= 30)
    assert.ok(!cut.endsWith('\ufffd'))
  })

  it('textOfContent maps blocks', () => {
    assert.equal(textOfContent([{ type: 'text', text: 'a' }, { type: 'image' }]), 'a <image>')
    assert.equal(textOfContent([{ type: 'reasoning', text: 'thinking' }]), 'thinking')
  })
})

describe('answerer decision matrix', () => {
  it('passes through outside approve-for-me modes', () => {
    assert.deepEqual(decide(undefined, 'allow'), { kind: 'pass' })
    assert.deepEqual(decide(undefined, 'deny'), { kind: 'pass' })
  })

  it('accept mode: allow claims, deny and failure pass to the user', () => {
    assert.deepEqual(decide('accept', 'allow'), { kind: 'claim', outcome: 'allowed-once' })
    assert.deepEqual(decide('accept', 'deny'), { kind: 'pass' })
    assert.deepEqual(decide('accept', 'failure'), { kind: 'pass' })
    assert.deepEqual(decide('accept', 'unconfigured'), { kind: 'pass' })
  })

  it('refuse mode: both allow and deny claim, failure fails closed', () => {
    assert.deepEqual(decide('refuse', 'allow'), { kind: 'claim', outcome: 'allowed-once' })
    assert.deepEqual(decide('refuse', 'deny'), { kind: 'claim', outcome: 'rejected' })
    assert.deepEqual(decide('refuse', 'failure'), { kind: 'claim', outcome: 'rejected' })
    assert.deepEqual(decide('refuse', 'unconfigured'), { kind: 'pass' })
  })

  it('abort claims cancelled in both modes', () => {
    assert.deepEqual(decide('accept', 'aborted'), { kind: 'claim', outcome: 'cancelled' })
    assert.deepEqual(decide('refuse', 'aborted'), { kind: 'claim', outcome: 'cancelled' })
  })

  it('resolves preset names and session folds', () => {
    assert.equal(resolveMode(PRESET_ACCEPT), 'accept')
    assert.equal(resolveMode(PRESET_REFUSE), 'refuse')
    assert.equal(resolveMode('workspace-write'), undefined)
    assert.equal(resolveMode(undefined), undefined)
    const events = [
      { type: 'permission/preset', data: { preset: 'workspace-write' } },
      { type: 'permission/preset', data: { preset: PRESET_REFUSE } },
    ]
    assert.equal(modeOfSession(events), 'refuse')
  })
})

describe('prompt assembly', () => {
  it('injects the tenant policy and the output contract', () => {
    const system = buildPolicyPrompt()
    assert.ok(system.includes('Outcome Policy'))
    assert.ok(system.includes('Data Exfiltration'))
    assert.ok(system.endsWith(`${OUTPUT_CONTRACT}\n`))
  })

  it('lays out the approval request block codex-style', () => {
    const userText = buildReviewUserPrompt({
      cwd: 'C:\\work',
      sessionId: 's-1',
      transcript: '[1] user: build it',
      toolName: 'pwsh',
      reason: 'Sandbox denied outbound write.',
      plannedAction: '{\n  "command": "whoami"\n}',
    })
    assert.match(userText, /ENVIRONMENT_CONTEXT: cwd=C:\\work/)
    assert.match(userText, />>> TRANSCRIPT START/)
    assert.match(userText, /Reviewed DSH session id: s-1/)
    assert.match(userText, />>> APPROVAL REQUEST START/)
    assert.match(userText, /Tool: pwsh/)
    assert.match(userText, /Sandbox denied outbound write\./)
    assert.match(userText, />>> APPROVAL REQUEST END/)
  })
})

describe('settings projection', () => {
  it('maps a complete selection', () => {
    assert.deepEqual(toSelection({ provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' }), {
      provider: 'deepseek-official',
      model: 'deepseek-chat',
      reasoningEffort: 'high',
    })
  })

  it('rejects unconfigured sections', () => {
    assert.equal(toSelection({}), undefined)
    assert.equal(toSelection({ provider: '', model: 'm' }), undefined)
    assert.equal(toSelection({ provider: 'p', model: '  ' }), undefined)
  })
})

describe('review decision records', () => {
  const assessment = { riskLevel: 'critical', userAuthorization: 'high', rationale: 'exfiltrates secrets' }

  it('builds and round-trips an approved record', () => {
    const args = buildReviewArgs({
      mode: 'accept',
      decision: 'approved',
      verdict: 'allow',
      toolName: 'pwsh',
      callId: 'c1',
      assessment,
    })
    assert.equal(args.mode, 'accept')
    assert.equal(args.decision, 'approved')
    assert.equal(args.verdict, 'allow')
    assert.equal(args.callId, 'c1')
    assert.equal(args.riskLevel, 'critical')
    assert.deepEqual(parseReviewArgs(encodeReviewArgs(args)), args)
  })

  it('maps a deny to escalated in accept mode and rejected in refuse mode', () => {
    const escalated = buildReviewArgs({ mode: 'accept', decision: 'escalated', verdict: 'deny', toolName: 'pwsh', assessment })
    assert.equal(escalated.decision, 'escalated')
    assert.equal(parseReviewArgs(JSON.stringify(escalated))?.decision, 'escalated')
    const rejected = buildReviewArgs({ mode: 'refuse', decision: 'rejected', verdict: 'deny', toolName: 'pwsh', assessment })
    assert.equal(rejected.decision, 'rejected')
  })

  it('carries a failure reason without assessment fields', () => {
    const args = buildReviewArgs({
      mode: 'accept',
      decision: 'escalated',
      verdict: 'failure',
      toolName: 'pwsh',
      failureReason: 'model call aborted',
    })
    assert.equal(args.rationale, 'model call aborted')
    assert.equal(args.riskLevel, undefined)
    assert.equal(parseReviewArgs(JSON.stringify(args))?.verdict, 'failure')
  })

  it('rejects malformed payloads', () => {
    assert.equal(parseReviewArgs(undefined), undefined)
    assert.equal(parseReviewArgs(''), undefined)
    assert.equal(parseReviewArgs('not json'), undefined)
    assert.equal(parseReviewArgs('{"v":2}'), undefined)
    assert.equal(parseReviewArgs('{"v":1,"toolName":"t","decision":"maybe","verdict":"deny","mode":"accept","rationale":""}'), undefined)
    assert.equal(parseReviewArgs('{"v":1,"toolName":"t","decision":"approved","verdict":"deny","mode":"accept","rationale":"x","riskLevel":"extreme"}'), undefined)
  })

  it('matches a review by callId first, then latest toolName fallback', () => {
    const nodes = [
      { data: { name: REVIEW_COMMAND_NAME, args: JSON.stringify(buildReviewArgs({ mode: 'accept', decision: 'escalated', verdict: 'deny', toolName: 'pwsh', callId: 'c1', assessment })) } },
      { data: { name: REVIEW_COMMAND_NAME, args: JSON.stringify(buildReviewArgs({ mode: 'accept', decision: 'escalated', verdict: 'deny', toolName: 'pwsh', callId: 'c2', assessment })) } },
      { data: { name: 'other', args: '{}' } },
    ]
    assert.equal(findMatchingReview(nodes, { callId: 'c2', toolName: 'pwsh' })?.callId, 'c2')
    assert.equal(findMatchingReview(nodes, { callId: 'missing', toolName: 'pwsh' }), undefined)
    assert.equal(findMatchingReview(nodes, { callId: null, toolName: 'pwsh' })?.callId, 'c2')
    assert.equal(findMatchingReview(nodes, { callId: null, toolName: 'missing' }), undefined)
    assert.equal(findMatchingReview([], { callId: 'c1', toolName: 'pwsh' }), undefined)
  })

  it('maps presentation tones', () => {
    assert.equal(decisionTone({ decision: 'approved', riskLevel: 'low' }), 'ok')
    assert.equal(decisionTone({ decision: 'rejected', riskLevel: 'critical' }), 'danger')
    assert.equal(decisionTone({ decision: 'escalated', riskLevel: 'low' }), 'warn')
    assert.equal(decisionTone({ decision: 'escalated', riskLevel: 'critical' }), 'danger')
  })
})
