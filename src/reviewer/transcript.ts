/**
 * Transcript builder: folds raw session log events into the codex-style
 * review transcript (chronological, numbered, budget-truncated) and recovers
 * the pending tool call's raw arguments for the approval-request block.
 *
 * Events are read from the live session log (`req.agent.session.events`);
 * only the model-facing surface events participate: user/message,
 * assistant/message, tool/call, tool/result.
 *
 * @module dsh-approve-for-me/reviewer/transcript
 */

/** Minimal structural view of one session log event (no live objects cross this boundary). */
export interface TranscriptEvent {
  type: string
  data?: unknown
}

/** Minimal content-block view used for text extraction. */
export interface TranscriptBlock {
  type: string
  text?: unknown
  name?: unknown
  arguments?: unknown
  content?: unknown
  toolCallId?: unknown
}

export interface TranscriptOptions {
  /** Total byte budget for the assembled transcript text. */
  maxBytes: number
  /** Per-entry byte budget before ellipsizing. */
  maxEntryBytes: number
  /** Byte budget for a recovered tool call's raw arguments. */
  maxToolArgsBytes: number
}

const TRUNCATED = '<guardian_truncated/>'
const ELLIPSIS = '…'

/** Text length in UTF-8 bytes (Node Buffer is fine on the host plane). */
export function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

/** Cut `text` down to `maxBytes` UTF-8 bytes, preserving whole code points. */
export function cutBytes(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) return text
  // Byte-walk: drop the tail until it fits, then trim a possibly-split
  // multi-byte code point from the end.
  let buf = Buffer.from(text, 'utf8')
  if (buf.length > maxBytes) buf = buf.subarray(0, maxBytes)
  let out = buf.toString('utf8')
  while (out.length > 0 && byteLength(out) > maxBytes) out = out.slice(0, -1)
  return out
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isBlock(value: unknown): value is TranscriptBlock {
  return isRecord(value) && typeof value.type === 'string'
}

function isBlockArray(value: unknown): value is TranscriptBlock[] {
  return Array.isArray(value) && value.every(isBlock)
}

/** Extract plain text from message content blocks, codex-snapshot style. */
export function textOfContent(content: unknown): string {
  if (!isBlockArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    switch (block.type) {
      case 'text':
      case 'reasoning':
        if (typeof block.text === 'string' && block.text.length > 0) parts.push(block.text)
        break
      case 'image':
        parts.push('<image>')
        break
      case 'tool-call':
        parts.push(`call ${String(block.name ?? 'tool')}(${typeof block.arguments === 'string' ? block.arguments : ''})`)
        break
      case 'tool-result':
        parts.push(textOfContent(block.content))
        break
      default:
        break
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

/** Read one message payload out of an event data record. */
function messageOf(data: unknown): unknown {
  if (!isRecord(data)) return undefined
  // 'user/message' carries the message directly; 'assistant/message' and
  // 'tool/result' carry `message`; fall back to `data` itself.
  if (isRecord(data.message)) return data.message
  if (isBlockArray(data.content)) return data
  return undefined
}

export interface TranscriptEntry {
  line: string
  bytes: number
}

/**
 * Fold the newest surface events (walked from the tail) into formatted lines.
 * Returns entries in CHRONOLOGICAL order with a leading marker when older
 * events were dropped by the budget.
 */
export function buildTranscript(events: readonly TranscriptEvent[], options: TranscriptOptions): string {
  const collected: TranscriptEntry[] = []
  let used = 0
  let truncatedHead = false
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    let line: string | undefined
    switch (event.type) {
      case 'user/message': {
        const message = messageOf(event.data)
        if (message !== undefined) {
          const text = textOfContent((message as { content?: unknown }).content)
          if (text.length > 0) line = `user: ${text}`
        }
        break
      }
      case 'assistant/message': {
        const message = messageOf(event.data)
        if (message !== undefined) {
          const text = textOfContent((message as { content?: unknown }).content)
          if (text.length > 0) line = `assistant: ${text}`
        }
        break
      }
      case 'tool/call': {
        const data = isRecord(event.data) ? event.data : undefined
        if (data !== undefined) {
          const name = String(data.name ?? 'tool')
          const args = typeof data.arguments === 'string' ? data.arguments : ''
          line = `tool ${name} call: ${args.length > 0 ? args : '{}'}`
        }
        break
      }
      case 'tool/result': {
        const message = messageOf(event.data)
        if (message !== undefined) {
          const record = message as { content?: unknown; isError?: unknown }
          const text = textOfContent(record.content)
          const flag = record.isError === true ? ' (error)' : ''
          line = `tool result:${flag} ${text}`
        }
        break
      }
      default:
        break
    }
    if (line === undefined) continue
    if (byteLength(line) > options.maxEntryBytes) line = `${cutBytes(line, options.maxEntryBytes)}${ELLIPSIS}`
    const bytes = byteLength(line)
    if (used + bytes > options.maxBytes) {
      truncatedHead = true
      break
    }
    used += bytes
    collected.push({ line, bytes })
  }
  collected.reverse()
  const numbered = collected.map((entry, index) => `[${index + 1}] ${entry.line}`)
  if (truncatedHead && collected.length > 0) numbered.unshift(`[0] ${TRUNCATED}`)
  return numbered.join('\n')
}

/**
 * Recover the raw model-produced arguments of the tool call being reviewed
 * (matched by callId), byte-truncated and pretty-printed when possible.
 */
export function findToolCallArguments(events: readonly TranscriptEvent[], callId: unknown, maxBytes: number): string | undefined {
  if (callId === undefined || callId === null) return undefined
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event.type !== 'tool/call') continue
    const data = isRecord(event.data) ? event.data : undefined
    if (data === undefined || data.callId !== callId) continue
    const raw = typeof data.arguments === 'string' ? data.arguments : ''
    if (raw.trim().length === 0) return undefined
    let rendered = raw
    try {
      rendered = JSON.stringify(JSON.parse(raw), null, 2)
    } catch {
      // keep the raw string
    }
    if (byteLength(rendered) > maxBytes) rendered = `${cutBytes(rendered, maxBytes)}${ELLIPSIS}${TRUNCATED}`
    return rendered
  }
  return undefined
}
