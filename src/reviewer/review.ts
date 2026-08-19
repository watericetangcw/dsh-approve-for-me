/**
 * One reviewer model call: assemble the messages, stream through the `llm`
 * service, reassemble the visible text, and parse it. Every failure mode —
 * adapter error, abort, timeout, non-JSON output — throws
 * {@link ReviewFailure}, which the answerer maps to its fail-closed policy.
 *
 * @module dsh-approve-for-me/reviewer/review
 */

import { createUserMessage } from '@deepseek-ai/dsh-llm/message'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { parseAssessment, type Assessment } from './parse'

/** Minimal face of the llm service this module consumes. */
export interface LlmFace {
  stream(options: GenerateOptions): AsyncIterable<{ type: string; [key: string]: unknown }>
}

export interface ReviewerSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface ReviewInput {
  llm: LlmFace
  selection: ReviewerSelection
  /** Full reviewer system prompt (policy template + tenant policy + contract). */
  system: string
  /** Assembled reviewer user prompt (environment + transcript + request). */
  userText: string
  /** Caller signal (the approval request signal); aborts map to cancellation upstream. */
  signal?: AbortSignal
  /** Fail-closed timeout in milliseconds. */
  timeoutMs: number
}

export class ReviewFailure extends Error {
  constructor(message: string) {
    super(`approve-for-me review failed: ${message}`)
    this.name = 'ReviewFailure'
  }
}

/** Minimal reasoning-effort brand cast; the id is an opaque string on the wire. */
function effort(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value
}

interface ChunkLike {
  type: string
  index?: unknown
  text?: unknown
  block?: unknown
  reason?: unknown
}

function blockText(block: unknown): string {
  if (typeof block === 'object' && block !== null) {
    const record = block as { type?: unknown; text?: unknown }
    if (record.type === 'text' && typeof record.text === 'string') return record.text
  }
  return ''
}

/** Stream one reviewer call and return the parsed assessment. */
export async function reviewRequest(input: ReviewInput): Promise<Assessment> {
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs)].filter((s): s is AbortSignal => s !== undefined))
  const messages = [createUserMessage({ content: [{ type: 'text', text: input.userText }], source: { kind: 'user' } })]
  const options: GenerateOptions = {
    provider: input.selection.provider,
    model: input.selection.model,
    messages,
    system: input.system,
    temperature: 0,
    // High reasoning-effort adapters spend output tokens on thinking first;
    // a tight cap can exhaust the budget mid-reasoning and leave the verdict
    // itself empty (finish `length`). 4096 keeps the call bounded while
    // leaving room for the JSON verdict after deep reasoning.
    maxTokens: 4096,
    signal,
    ...effort(input.selection.reasoningEffort) === undefined ? {} : { reasoningEffort: effort(input.selection.reasoningEffort) as never },
  }
  const assembled = new Map<number, string>()
  let finishKind: string | undefined
  let finishFailure: string | undefined
  try {
    for await (const raw of input.llm.stream(options)) {
      const chunk = raw as ChunkLike
      switch (chunk.type) {
        case 'text-delta': {
          const index = typeof chunk.index === 'number' ? chunk.index : 0
          assembled.set(index, (assembled.get(index) ?? '') + (typeof chunk.text === 'string' ? chunk.text : ''))
          break
        }
        case 'block-end': {
          const index = typeof chunk.index === 'number' ? chunk.index : 0
          const text = blockText(chunk.block)
          if (text.length > 0) assembled.set(index, text)
          break
        }
        case 'finish': {
          const reason = chunk.reason as { kind?: string; failure?: { message?: unknown } } | undefined
          finishKind = reason?.kind
          if (finishKind === 'error' || finishKind === 'aborted' || finishKind === 'max-tokens') {
            const failure = reason?.failure as { message?: unknown } | undefined
            finishFailure = typeof failure?.message === 'string'
              ? failure.message
              : finishKind === 'max-tokens'
                ? 'the reviewer output budget was exhausted before a verdict (finish=max-tokens)'
                : `model call ${finishKind}`
          }
          break
        }
        default:
          break
      }
    }
  } catch (error) {
    if (signal.aborted) throw new ReviewFailure('aborted or timed out')
    throw new ReviewFailure(error instanceof Error ? error.message : String(error))
  }
  if (signal.aborted) throw new ReviewFailure('aborted or timed out')
  if (finishKind === 'error' || finishKind === 'aborted' || finishKind === 'max-tokens') {
    throw new ReviewFailure(finishFailure ?? `model call ${finishKind}`)
  }
  const text = [...assembled.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value).join('').trim()
  if (text.length === 0) {
    throw new ReviewFailure('model produced no visible output (a reasoning-only or empty completion)')
  }
  return parseAssessment(text)
}
