/**
 * dsh-approve-for-me client plugin.
 *
 * Registers four surfaces:
 * - `settings.section` — the Approve For Me page (reviewer provider/model/
 *   reasoning effort), with a Menu-based selector styled after the composer
 *   model selector instead of native <select> rows;
 * - `conversation.chat.commandview` key `approve-for-me-review` — the durable
 *   review decision rows (approved / rejected / escalated) rendered in the
 *   chat flow beside the tool rows they decided on;
 * - `conversation.composer` priority 0 — an approval takeover that renders a
 *   prominent "Approve For Me 未通过" warning panel for Accept Only
 *   escalations, falling through to the shipped panel for every other ask;
 * - icon enhancements: a CSS glyph for the composer access-mode pill and a
 *   DOM enhancer that gives the AFM settings nav row and the AFM mode-menu
 *   entries their own shield icon (both degrade silently if the product DOM
 *   changes — the settings.section slot has no icon option and the
 *   permission glyph map lives in shipped ui-conversation code).
 *
 * @module dsh-approve-for-me/client
 */

import { useEffect, useMemo, useState } from 'react'
import { Button, DisclosureRow, IconCheckOutline16, IconChevronDownOutline14, IconCloseFill14, IconSparkle16, IconWarningOutline16, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import { conversationContextKey } from '@deepseek-ai/dsh-client-runtime/client'
import { decisionTone, findMatchingReview, parseReviewArgs, REVIEW_COMMAND_NAME, type ReviewArgs } from './review/decision'

const NS = 'approve-for-me'

/** Mode display names, owned by this bundle's cordis.patch.yml preset table. */
const MODE_NAMES = ['Approve For Me (Accept Only)', 'Approve For Me (Accept & Refuse)'] as const

const DICTS = {
  zh: {
    'nav': 'Approve For Me',
    'title': 'Approve For Me 审批模型',
    'intro': '选择用于自动审核提权请求的 reviewer 模型与推理强度。未配置时，Approve For Me 模式会退回人工审批。',
    'provider': '模型提供方',
    'model': '模型',
    'effort': '推理强度',
    'effort.default': '默认（由适配器决定）',
    'provider.placeholder': '选择提供方',
    'model.placeholder': '选择模型',
    'effort.placeholder': '选择推理强度',
    'save': '保存',
    'reset': '重置为手动审批',
    'saving': '保存中…',
    'saved': '已保存',
    'notConfigured': '尚未配置 reviewer 模型 — 当前为手动审批。',
    'configured': '已配置：',
    'error': '加载或保存失败：',
    'retry': '重试',
    'readOnly': '设置文档只读，无法保存。',
    'catalogFailures': '部分提供方的模型列表加载失败：',
    'noModels': '该提供方暂无可选模型。',
    'review.approved': '已批准',
    'review.rejected': '已拒绝',
    'review.escalated': '未通过 · 已提交人工审批',
    'review.risk': '风险',
    'review.rationale': '评估理由',
    'review.facts': '评估详情',
    'review.mode': '模式',
    'review.mode.accept': 'Approve For Me (Accept Only)',
    'review.mode.refuse': 'Approve For Me (Accept & Refuse)',
    'review.auth': '用户授权',
    'review.verdict': '评估结论',
    'review.verdict.allow': '允许',
    'review.verdict.deny': '拒绝',
    'review.verdict.failure': '评估失败',
    'risk.low': '低',
    'risk.medium': '中',
    'risk.high': '高',
    'risk.critical': '核心',
    'risk.unknown': '未知',
    'auth.unknown': '未知',
    'auth.low': '低',
    'auth.medium': '中',
    'auth.high': '高',
    'panel.warnTitle': 'Approve For Me 未通过该请求',
    'panel.riskBadge': '风险评估',
    'panel.rationale': '评估理由',
    'panel.reject': '拒绝',
    'panel.allowOnce': '仍要允许一次',
    'panel.failureNote': '自动评估失败，已交回人工审批：',
  },
  en: {
    'nav': 'Approve For Me',
    'title': 'Approve For Me reviewer model',
    'intro': 'Choose the reviewer model and reasoning effort used to auto-review escalation requests. When unset, Approve For Me modes fall back to manual approval.',
    'provider': 'Provider',
    'model': 'Model',
    'effort': 'Reasoning effort',
    'effort.default': 'Default (adapter decides)',
    'provider.placeholder': 'Pick a provider',
    'model.placeholder': 'Pick a model',
    'effort.placeholder': 'Pick an effort',
    'save': 'Save',
    'reset': 'Reset to manual approval',
    'saving': 'Saving…',
    'saved': 'Saved',
    'notConfigured': 'No reviewer model configured — requests go to manual approval.',
    'configured': 'Configured:',
    'error': 'Load or save failed:',
    'retry': 'Retry',
    'readOnly': 'The settings document is read-only; changes cannot be saved.',
    'catalogFailures': 'Model lists failed to load for some providers:',
    'noModels': 'This provider currently advertises no models.',
    'review.approved': 'Approved',
    'review.rejected': 'Rejected',
    'review.escalated': 'Not passed · escalated to you',
    'review.risk': 'Risk',
    'review.rationale': 'Rationale',
    'review.facts': 'Assessment details',
    'review.mode': 'Mode',
    'review.mode.accept': 'Approve For Me (Accept Only)',
    'review.mode.refuse': 'Approve For Me (Accept & Refuse)',
    'review.auth': 'User authorization',
    'review.verdict': 'Verdict',
    'review.verdict.allow': 'Allow',
    'review.verdict.deny': 'Deny',
    'review.verdict.failure': 'Review failed',
    'risk.low': 'Low',
    'risk.medium': 'Medium',
    'risk.high': 'High',
    'risk.critical': 'Critical',
    'risk.unknown': 'Unknown',
    'auth.unknown': 'Unknown',
    'auth.low': 'Low',
    'auth.medium': 'Medium',
    'auth.high': 'High',
    'panel.warnTitle': 'Approve For Me did not pass this request',
    'panel.riskBadge': 'Risk assessment',
    'panel.rationale': 'Rationale',
    'panel.reject': 'Reject',
    'panel.allowOnce': 'Allow once anyway',
    'panel.failureNote': 'The automatic review failed; the request is now yours to decide:',
  },
} as const

type Dict = (typeof DICTS)['zh']
type TFunc = (key: string) => string

function dictT(t: (key: keyof Dict) => string): TFunc {
  return t as TFunc
}

interface RpcEnvelope<T> {
  result: { ok: boolean; value?: T; error?: { message?: string } }
}

interface ReviewerValue {
  provider?: string
  model?: string
  reasoningEffort?: string
}

interface NamespaceView {
  ns: string
  value?: ReviewerValue
  revision: number
}

interface DescribeValue {
  writable: boolean
  namespaces: NamespaceView[]
}

interface EffortView {
  id: string
  name: string
  description?: string
}

interface ModelView {
  id: string
  name: string
  description?: string
  reasoning?: { efforts: EffortView[]; defaultEffort?: string }
}

interface GroupView {
  id: string
  name: string
  models: ModelView[]
}

interface ModelsValue {
  groups: GroupView[]
  failures: { id: string; name: string; message: string }[]
}

interface ApiFace {
  settings: {
    describe(req: {}): Promise<RpcEnvelope<DescribeValue>>
    mutate(req: { ns: string; ops: { op: 'set' | 'unset'; path: string[]; value?: unknown }[]; expectedRevision?: number }): Promise<RpcEnvelope<NamespaceView>>
    replace(req: { ns: string; section: object; expectedRevision?: number }): Promise<RpcEnvelope<NamespaceView>>
  }
  llm: {
    models(req: {}): Promise<RpcEnvelope<ModelsValue>>
  }
}

interface SectionProps {
  api: ApiFace
  t: (key: keyof Dict) => string
}

interface PageState {
  status: 'loading' | 'ready' | 'error'
  error: string | null
  writable: boolean
  view: NamespaceView | null
  groups: GroupView[]
  failures: ModelsValue['failures']
  saving: boolean
  saved: boolean
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// ---------------------------------------------------------------------------
// Review decision rows (conversation.chat.commandview key approve-for-me-review)
// ---------------------------------------------------------------------------

interface CommandNodeLike {
  name?: string | null
  args?: string | null
}

function ReviewRowIcon({ tone }: { tone: 'ok' | 'danger' | 'warn' }) {
  if (tone === 'ok') return <IconCheckOutline16 />
  if (tone === 'warn') return <IconWarningOutline16 />
  return <IconCloseFill14 />
}

/** One durable decision row, rendered in the chat flow beside the tool rows. */
function AfmReviewRow({ node, t }: { node: CommandNodeLike; t: TFunc }) {
  const [expanded, setExpanded] = useState(false)
  const review = useMemo(() => parseReviewArgs(node.args), [node.args])
  if (review === undefined) return null
  const tone = decisionTone(review)
  const risk = review.riskLevel === undefined ? t('risk.unknown') : t(`risk.${review.riskLevel}`)
  const summary = `${t(`review.${review.decision}`)} ${review.toolName} · ${t('review.risk')} ${risk}`
  const mode = review.mode === 'accept' ? t('review.mode.accept') : t('review.mode.refuse')
  const auth = review.userAuthorization === undefined ? t('auth.unknown') : t(`auth.${review.userAuthorization}`)
  const verdict = t(`review.verdict.${review.verdict}`)
  const detail = (
    <div className="dsh-afm-detail">
      <div className="dsh-afm-detailRationale">{review.rationale}</div>
      <div className="dsh-afm-facts">
        <div className="dsh-afm-fact"><span className="dsh-afm-factKey">{t('review.mode')}</span><span className="dsh-afm-factValue">{mode}</span></div>
        <div className="dsh-afm-fact"><span className="dsh-afm-factKey">{t('review.risk')}</span><span className="dsh-afm-factValue">{risk}</span></div>
        <div className="dsh-afm-fact"><span className="dsh-afm-factKey">{t('review.auth')}</span><span className="dsh-afm-factValue">{auth}</span></div>
        <div className="dsh-afm-fact"><span className="dsh-afm-factKey">{t('review.verdict')}</span><span className="dsh-afm-factValue">{verdict}</span></div>
      </div>
    </div>
  )
  return (
    <div className="dsh-afm-row" data-tone={tone}>
      <DisclosureRow
        icon={<ReviewRowIcon tone={tone} />}
        title="Approve For Me"
        open={expanded}
        expandable
        expandOnRowClick
        keepContentWhenOpen
        onToggle={() => setExpanded((value) => !value)}
        rowClassName="dsh-afm-rowHeader"
        leadingClassName="dsh-afm-rowIcon"
        titleClassName="dsh-afm-rowTitle"
        chevronClassName="dsh-afm-rowChevron"
        collapsedContent={<><span className="dsh-afm-sep" aria-hidden="true" /><span className="dsh-afm-summary">{summary}</span></>}
      >
        {detail}
      </DisclosureRow>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Accept Only escalation warning panel (conversation.composer takeover)
// ---------------------------------------------------------------------------

interface PendingWaitLike {
  key: string
  sessionId: string
  payload: {
    approvalId?: unknown
    toolName?: unknown
    callId?: unknown
    reason?: unknown
  }
  respond(result: { ok: boolean; value: unknown }): Promise<{ accepted: boolean; reason?: string }>
}

interface PendingInteractionLike {
  kind: string
  payload?: {
    callId?: unknown
    toolName?: unknown
  }
}

interface ChatSnapshotLike {
  chat?: {
    nodes?: {
      values(): readonly { data?: { name?: unknown; args?: unknown } }[]
      get(key: string): { data?: { root?: unknown } } | undefined
    }
  }
}

interface ComposerOwner {
  interactions: readonly PendingInteractionLike[]
  session: ChatSnapshotLike | undefined
}

interface ApprovalMatch {
  wait: PendingWaitLike
  review: ReviewArgs
}

/** Composer chain selector: claim only approvals with a matching escalated review. */
function selectAfmApproval(owner: ComposerOwner): ApprovalMatch | null {
  const approval = owner.interactions.find((interaction) => interaction.kind === 'approval')
  if (approval === undefined) return null
  if (owner.session === undefined) return null
  const nodes = owner.session.chat?.nodes?.values() ?? []
  const review = findMatchingReview(nodes, {
    callId: typeof approval.payload?.callId === 'string' ? approval.payload.callId : null,
    toolName: typeof approval.payload?.toolName === 'string' ? approval.payload.toolName : null,
  })
  if (review === undefined) return null
  if (review.decision !== 'escalated') return null
  return { wait: approval as unknown as PendingWaitLike, review }
}

function commandOf(call: unknown): string | undefined {
  if (call === undefined || call === null) return undefined
  try {
    const record = call as { argsRaw?: unknown }
    if (typeof record.argsRaw !== 'string') return undefined
    const args = JSON.parse(record.argsRaw)
    return typeof args.command === 'string' ? args.command : undefined
  } catch {
    return undefined
  }
}

interface PanelProps {
  matched: ApprovalMatch
  t: TFunc
  useSession(selector: (snapshot: ChatSnapshotLike) => unknown): unknown
}

/** Warning takeover of the approval prompt for AFM-denied Accept Only escalations. */
function AfmApprovalPanel({ matched, t, useSession }: PanelProps) {
  const { wait, review } = matched
  const [answered, setAnswered] = useState(false)
  const risk = review.riskLevel === undefined ? t('risk.unknown') : t(`risk.${review.riskLevel}`)
  const tone = review.riskLevel === 'low' ? 'warn' : 'danger'
  const command = useSession((snapshot) => {
    const callId = wait.payload.callId
    if (typeof callId !== 'string') return undefined
    const chat = snapshot.chat
    if (chat === undefined || chat.nodes === undefined) return undefined
    const root = chat.nodes.get(conversationContextKey('tool-call', callId))?.data?.root
    const call = root as { callId?: unknown; argsRaw?: unknown } | undefined
    if (call === undefined || call.callId !== callId) return undefined
    return commandOf(call)
  }) as string | undefined
  const answer = (outcome: 'allowed-once' | 'rejected') => {
    setAnswered(true)
    wait.respond({
      ok: true,
      value: { sessionId: wait.sessionId, approvalId: wait.payload.approvalId, outcome },
    }).then((receipt) => {
      if (!receipt.accepted) {
        setAnswered(false)
        throw new Error(receipt.reason ?? 'approval response rejected')
      }
    }).catch(() => {
      setAnswered(false)
    })
  }
  const headline = typeof wait.payload.reason === 'string' && wait.payload.reason.length > 0
    ? wait.payload.reason
    : t('panel.warnTitle')
  return (
    <div className="dsh-afm-approvalRoot" data-approval-key={wait.key}>
      <div className="dsh-afm-approvalCard" data-tone={tone}>
        <div className="dsh-afm-approvalStrip" data-tone={tone}>
          <IconWarningOutline16 className="dsh-afm-approvalStripIcon" />
          <span className="dsh-afm-approvalStripText">{t('panel.warnTitle')}</span>
          <span className="dsh-afm-approvalBadge" data-tone={tone}>{t('panel.riskBadge')} · {risk}</span>
        </div>
        <div className="dsh-afm-approvalBody">
          <div className="dsh-afm-approvalHeadline">{headline}</div>
          {command !== undefined ? <div className="dsh-afm-approvalCommand">{command}</div> : null}
          {review.verdict === 'failure' && typeof review.rationale === 'string' && review.rationale.length > 0
            ? <div className="dsh-afm-approvalFailure">{t('panel.failureNote')} {review.rationale}</div>
            : review.verdict === 'deny' && typeof review.rationale === 'string' && review.rationale.length > 0
              ? <div className="dsh-afm-approvalRationale"><span className="dsh-afm-approvalRationaleKey">{t('panel.rationale')}：</span>{review.rationale}</div>
              : null}
        </div>
        <div className="dsh-afm-approvalActions">
          <Button variant="outline" className="dsh-afm-approvalReject" disabled={answered} onClick={() => answer('rejected')}>{t('panel.reject')}</Button>
          <Button variant="primary" disabled={answered} onClick={() => answer('allowed-once')}>{t('panel.allowOnce')}</Button>
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Settings page (Menu-based model selector)
// ---------------------------------------------------------------------------

interface PillMenuProps {
  value: string
  placeholder: string
  items: { id: string; label: string; disabled?: boolean }[]
  selectedId?: string
  disabled: boolean
  onSelect(id: string): void
}

/** Trigger pill + dropdown menu, styled after the composer model selector. */
function PillMenu({ value, placeholder, items, selectedId, disabled, onSelect }: PillMenuProps) {
  const [open, setOpen] = useState(false)
  return (
    <Menu
      open={open}
      onClose={() => setOpen(false)}
      items={items.map((item) => ({ id: item.id, label: item.label, disabled: item.disabled }))}
      selectedId={selectedId}
      onSelect={(id) => {
        setOpen(false)
        onSelect(id)
      }}
      align="start"
      portal
      className="dsh-afm-menu"
      anchor={(
        <button
          type="button"
          className="dsh-afm-trigger"
          disabled={disabled}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        >
          <span className="dsh-afm-triggerLabel">{value !== '' ? value : placeholder}</span>
          <IconChevronDownOutline14 className="dsh-afm-chevron" />
        </button>
      )}
    />
  )
}

function Section(props: SectionProps) {
  const { api, t } = props
  const tf = dictT(t)
  const [state, setState] = useState<PageState>({
    status: 'loading',
    error: null,
    writable: false,
    view: null,
    groups: [],
    failures: [],
    saving: false,
    saved: false,
  })
  const [draft, setDraft] = useState<ReviewerValue>({})

  const load = async () => {
    setState((s) => ({ ...s, status: 'loading', error: null }))
    try {
      const [settingsResponse, modelsResponse] = await Promise.all([api.settings.describe({}), api.llm.models({})])
      if (!settingsResponse.result.ok) throw new Error(settingsResponse.result.error?.message ?? 'settings.describe failed')
      if (!modelsResponse.result.ok) throw new Error(modelsResponse.result.error?.message ?? 'llm.models failed')
      const described = settingsResponse.result.value as DescribeValue
      const namespaces = described.namespaces ?? []
      const view = namespaces.find((entry) => entry.ns === NS) ?? null
      const value = view?.value ?? {}
      setDraft({ provider: value.provider ?? '', model: value.model ?? '', reasoningEffort: value.reasoningEffort ?? '' })
      const modelsValue = modelsResponse.result.value as ModelsValue
      setState((s) => ({
        ...s,
        status: 'ready',
        error: null,
        writable: described.writable,
        view,
        groups: modelsValue.groups ?? [],
        failures: modelsValue.failures ?? [],
      }))
    } catch (error) {
      setState((s) => ({ ...s, status: 'error', error: messageOf(error) }))
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const save = async () => {
    if (state.view === null || state.saving) return
    setState((s) => ({ ...s, saving: true, saved: false, error: null }))
    try {
      const ops: { op: 'set' | 'unset'; path: string[]; value?: unknown }[] = [
        { op: 'set', path: ['provider'], value: draft.provider ?? '' },
        { op: 'set', path: ['model'], value: draft.model ?? '' },
      ]
      if (draft.reasoningEffort === '') {
        ops.push({ op: 'unset', path: ['reasoningEffort'] })
      } else {
        ops.push({ op: 'set', path: ['reasoningEffort'], value: draft.reasoningEffort })
      }
      const response = await api.settings.mutate({ ns: NS, ops, expectedRevision: state.view.revision })
      if (!response.result.ok) throw new Error(response.result.error?.message ?? 'settings.mutate failed')
      const next = response.result.value as NamespaceView
      setState((s) => ({ ...s, view: next, saving: false, saved: true }))
    } catch (error) {
      setState((s) => ({ ...s, saving: false, saved: false, error: messageOf(error) }))
    }
  }

  const reset = async () => {
    if (state.view === null || state.saving) return
    setState((s) => ({ ...s, saving: true, saved: false, error: null }))
    try {
      const response = await api.settings.replace({ ns: NS, section: {}, expectedRevision: state.view.revision })
      if (!response.result.ok) throw new Error(response.result.error?.message ?? 'settings.replace failed')
      const next = response.result.value as NamespaceView
      setDraft({ provider: '', model: '', reasoningEffort: '' })
      setState((s) => ({ ...s, view: next, saving: false, saved: true }))
    } catch (error) {
      setState((s) => ({ ...s, saving: false, saved: false, error: messageOf(error) }))
    }
  }

  const selectedGroup = state.groups.find((group) => group.id === draft.provider)
  const selectedModel = selectedGroup?.models.find((model) => model.id === draft.model)
  const efforts = selectedModel?.reasoning?.efforts ?? []
  const configured = draft.provider !== '' && draft.model !== ''

  const providerItems = state.groups.map((group) => ({ id: group.id, label: `${group.name} (${group.id})` }))
  const modelItems = (selectedGroup?.models ?? []).map((model) => ({ id: model.id, label: `${model.name} (${model.id})` }))
  const effortItems = [
    { id: '', label: t('effort.default') },
    ...efforts.map((effort) => ({ id: effort.id, label: effort.description !== undefined ? `${effort.name} — ${effort.description}` : effort.name })),
  ]

  const providerLabel = draft.provider !== '' && selectedGroup === undefined ? draft.provider : selectedGroup?.name
  const modelLabel = draft.model !== '' && selectedModel === undefined ? draft.model : selectedModel?.name
  const effortLabel = draft.reasoningEffort === ''
    ? t('effort.default')
    : efforts.find((effort) => effort.id === draft.reasoningEffort)?.name ?? draft.reasoningEffort

  return (
    <div className="dsh-afm">
      <div className="dsh-afm-heading">
        <IconSparkle16 className="dsh-afm-headingIcon" />
        <span className="dsh-afm-headingTitle">{t('title')}</span>
      </div>
      <div className="dsh-afm-intro">{t('intro')}</div>
      <div className="dsh-afm-status">
        {configured ? <>{t('configured')} <code>{draft.provider}/{draft.model}{draft.reasoningEffort !== '' ? ` · ${draft.reasoningEffort}` : ''}</code></> : t('notConfigured')}
      </div>
      {state.status === 'loading' ? <div className="dsh-afm-loading">…</div> : null}
      {state.status === 'error' ? (
        <div className="dsh-afm-error">
          {t('error')} {state.error}
          <button type="button" className="dsh-afm-btn" onClick={() => void load()}>{t('retry')}</button>
        </div>
      ) : null}
      {state.status === 'ready' ? (
        <>
          <div className="dsh-afm-row">
            <label className="dsh-afm-label" htmlFor="dsh-afm-provider">{t('provider')}</label>
            <PillMenu
              value={providerLabel ?? ''}
              placeholder={t('provider.placeholder')}
              items={providerItems}
              selectedId={draft.provider ?? ''}
              disabled={state.saving}
              onSelect={(id) => setDraft((d) => ({ ...d, provider: id, model: '', reasoningEffort: '' }))}
            />
          </div>
          <div className="dsh-afm-row">
            <label className="dsh-afm-label" htmlFor="dsh-afm-model">{t('model')}</label>
            <PillMenu
              value={modelLabel ?? ''}
              placeholder={t('model.placeholder')}
              items={modelItems}
              selectedId={draft.model ?? ''}
              disabled={state.saving || draft.provider === ''}
              onSelect={(id) => setDraft((d) => ({ ...d, model: id, reasoningEffort: '' }))}
            />
            {draft.provider !== '' && selectedGroup !== undefined && (selectedGroup.models.length === 0) ? <span className="dsh-afm-hint">{t('noModels')}</span> : null}
          </div>
          <div className="dsh-afm-row">
            <label className="dsh-afm-label" htmlFor="dsh-afm-effort">{t('effort')}</label>
            <PillMenu
              value={effortLabel ?? ''}
              placeholder={t('effort.placeholder')}
              items={effortItems}
              selectedId={draft.reasoningEffort ?? ''}
              disabled={state.saving || draft.model === ''}
              onSelect={(id) => setDraft((d) => ({ ...d, reasoningEffort: id }))}
            />
          </div>
          {state.failures.length > 0 ? (
            <div className="dsh-afm-hint">
              {t('catalogFailures')} {state.failures.map((failure) => failure.name).join(', ')}
            </div>
          ) : null}
          <div className="dsh-afm-actions">
            <button type="button" className="dsh-afm-btn dsh-afm-btn-primary" onClick={() => void save()} disabled={state.saving || !state.writable || !configured}>
              {state.saving ? t('saving') : t('save')}
            </button>
            <button type="button" className="dsh-afm-btn" onClick={() => void reset()} disabled={state.saving || !state.writable}>
              {t('reset')}
            </button>
            {state.saved ? <span className="dsh-afm-saved">{t('saved')}</span> : null}
          </div>
          {!state.writable ? <div className="dsh-afm-hint">{t('readOnly')}</div> : null}
        </>
      ) : null}
      {state.error !== null && state.status === 'ready' ? (
        <div className="dsh-afm-error">{t('error')} {state.error}</div>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Icon enhancements (mode pill + settings nav + mode-menu entries)
// ---------------------------------------------------------------------------

/** Shield-and-check glyph used for the AFM identity, drawn as an inline SVG path set. */
const SHIELD_CHECK_PATHS = [
  'M8 1.5 13 3.5v3.7c0 3.2-2.1 5.6-5 6.8-2.9-1.2-5-3.6-5-6.8V3.5Z',
  'm5.5 7.5 1.7 1.7 3.3-3.4',
]

function shieldSvg(size: number): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of SHIELD_CHECK_PATHS) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', d)
    path.setAttribute('stroke', 'currentColor')
    path.setAttribute('stroke-width', '1.25')
    path.setAttribute('stroke-linejoin', 'round')
    path.setAttribute('stroke-linecap', 'round')
    svg.appendChild(path)
  }
  return svg
}

function firstTextSpan(element: Element): { span: Element; text: string } | undefined {
  for (const child of Array.from(element.children)) {
    if (child.tagName !== 'SPAN') continue
    const text = child.textContent?.trim() ?? ''
    if (text.length > 0) return { span: child, text }
  }
  return undefined
}

/**
 * Best-effort icon pass over product DOM the plugin cannot reach through
 * slots: the AFM settings nav row (the settings.section slot has no icon
 * option — unknown ids get the gear) and the AFM rows inside the permission
 * mode menus (the glyph map lives in shipped ui-conversation code). Every
 * step is text-matched and idempotent; when the product DOM drifts the pass
 * simply stops matching and the product's own glyphs remain.
 */
function enhanceIconsOnce() {
  // Settings nav row: our section cell renders `<svg gear> + label`.
  for (const button of Array.from(document.querySelectorAll<HTMLElement>('nav button'))) {
    if (button.textContent?.trim() !== 'Approve For Me') continue
    if (button.dataset.afmNavIcon === 'true') continue
    const svg = button.querySelector<SVGSVGElement>(':scope > svg')
    if (svg === null) continue
    const replacement = shieldSvg(16)
    replacement.setAttribute('class', svg.getAttribute('class') ?? '')
    svg.replaceWith(replacement)
    button.dataset.afmNavIcon = 'true'
  }
  // Permission mode menus: menu items / popup rows / trigger pills named
  // after one of the two AFM modes get a leading shield icon.
  for (const target of Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="option"], [aria-haspopup="menu"]'))) {
    if (target.dataset.afmModeIcon === 'true') continue
    // The composer access-mode pill is covered by the CSS aria-label rule.
    if ((target.getAttribute('aria-label') ?? '').includes('Approve For Me')) continue
    const found = firstTextSpan(target)
    if (found === undefined) continue
    if (!MODE_NAMES.includes(found.text as (typeof MODE_NAMES)[number])) continue
    const icon = shieldSvg(16)
    icon.dataset.afmModeIcon = 'true'
    icon.setAttribute('class', 'dsh-afm-modeicon')
    found.span.before(icon)
    target.dataset.afmModeIcon = 'true'
  }
}

const CSS = `.dsh-afm{display:flex;flex-direction:column;gap:10px;max-width:560px;padding:4px 0}.dsh-afm-heading{display:flex;align-items:center;gap:8px}.dsh-afm-headingIcon{color:var(--dsw-alias-state-business-primary,#2563eb);flex:none}.dsh-afm-headingTitle{font-size:15px;font-weight:500;line-height:24px}.dsh-afm-intro{color:var(--dsw-alias-text-secondary,inherit);font-size:13px}.dsh-afm-status{font-size:13px}.dsh-afm-row{display:flex;flex-direction:column;gap:4px}.dsh-afm-label{font-size:12px;font-weight:600}.dsh-afm-actions{display:flex;align-items:center;gap:8px;margin-top:4px}.dsh-afm-btn{padding:6px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border,currentColor);background:transparent;color:inherit;font:inherit;cursor:pointer}.dsh-afm-btn:disabled{opacity:.55;cursor:default}.dsh-afm-btn-primary{background:var(--dsw-alias-button-info-fill,#2563eb);border-color:transparent;color:#fff}.dsh-afm-hint,.dsh-afm-error{font-size:12px}.dsh-afm-error{color:var(--dsw-alias-danger,currentColor)}.dsh-afm-saved{font-size:12px;color:var(--dsw-alias-success,currentColor)}
.dsh-afm-trigger{min-width:0;max-width:340px;width:fit-content;height:28px;color:var(--dsw-alias-label-secondary);cursor:pointer;background:0 0;border:none;border-radius:24px;outline:none;align-items:center;gap:4px;padding:0 8px 0 12px;font-size:13px;font-weight:500;line-height:20px;display:flex}.dsh-afm-trigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.dsh-afm-trigger:focus-visible{box-shadow:0 0 0 2px var(--dsw-alias-border-l3)}.dsh-afm-trigger:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}.dsh-afm-triggerLabel{text-overflow:ellipsis;white-space:nowrap;min-width:0;overflow:hidden}.dsh-afm-chevron{color:var(--dsw-alias-label-caption);flex:none}.dsh-afm-menu{border:1px solid var(--dsw-alias-border-inverted);background:var(--dsw-specific-menu);box-shadow:var(--dsw-shadow-lv3);border-radius:12px;max-height:min(360px,100vh - 96px);min-width:240px;max-width:min(320px,100vw - 32px)}
.dsh-afm-rowHeader{width:100%}.dsh-afm-rowIcon{color:var(--dsw-alias-state-success-primary,#16a34a)}.dsh-afm-row[data-tone=danger] .dsh-afm-rowIcon{color:var(--dsw-alias-state-error-primary,#dc2626)}.dsh-afm-row[data-tone=warn] .dsh-afm-rowIcon{color:var(--dsw-alias-state-warn-primary,#d97706)}.dsh-afm-rowTitle{font-weight:500}.dsh-afm-sep{color:var(--dsw-alias-label-quaternary,#94a3b8);margin:0 6px}.dsh-afm-summary{color:var(--dsw-alias-label-secondary);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dsh-afm-row[data-tone=danger] .dsh-afm-summary{color:var(--dsw-alias-state-error-primary,#dc2626)}.dsh-afm-row[data-tone=warn] .dsh-afm-summary{color:var(--dsw-alias-state-warn-primary,#d97706)}.dsh-afm-detail{border-left:2px solid var(--dsw-alias-border-l2);margin:2px 0 6px 8px;padding:2px 0 2px 10px;font-size:12px;line-height:18px;display:flex;flex-direction:column;gap:6px}.dsh-afm-detailRationale{color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere}.dsh-afm-facts{display:flex;flex-wrap:wrap;gap:4px 14px}.dsh-afm-fact{display:flex;gap:4px}.dsh-afm-factKey{color:var(--dsw-alias-label-tertiary)}.dsh-afm-factValue{color:var(--dsw-alias-label-primary)}
.dsh-afm-approvalRoot{padding:8px calc(var(--dsh-composer-side-clearance,0px) + 16px) 12px;flex-direction:column;align-items:center;display:flex}.dsh-afm-approvalCard{width:100%;max-width:var(--dsh-chat-content-width,720px);border:1px solid var(--dsw-alias-state-error-primary,#dc2626);background:var(--dsw-specific-input-major);box-shadow:var(--dsw-shadow-lv2);border-radius:20px;overflow:hidden}.dsh-afm-approvalCard[data-tone=warn]{border-color:var(--dsw-alias-state-warn-secondary,#f59e0b)}.dsh-afm-approvalStrip{background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary,#dc2626);align-items:center;gap:8px;padding:10px 16px;font-size:13px;line-height:18px;display:flex}.dsh-afm-approvalStrip[data-tone=warn]{background:var(--dsw-alias-state-warn-tertiary,#fef3c7);color:var(--dsw-alias-state-warn-primary,#d97706)}.dsh-afm-approvalStripIcon{flex:none}.dsh-afm-approvalStripText{font-weight:600;flex:none}.dsh-afm-approvalBadge{background:var(--dsw-alias-state-error-primary,#dc2626);color:#fff;border-radius:999px;padding:1px 10px;font-size:12px;line-height:18px;flex:none}.dsh-afm-approvalBadge[data-tone=warn]{background:var(--dsw-alias-state-warn-primary,#d97706)}.dsh-afm-approvalBody{box-sizing:border-box;max-height:var(--dsh-composer-text-max-height,200px);flex-direction:column;gap:6px;padding:12px 16px 0;display:flex;overflow-y:auto}.dsh-afm-approvalHeadline{color:var(--dsw-alias-label-primary);font-size:15px;font-weight:500;line-height:24px}.dsh-afm-approvalCommand{color:var(--dsw-alias-label-tertiary);font-family:var(--ds-font-family-code,monospace);word-break:break-all;font-size:13px;line-height:20px}.dsh-afm-approvalFailure,.dsh-afm-approvalRationale{font-size:12px;line-height:18px}.dsh-afm-approvalFailure{color:var(--dsw-alias-state-error-primary,#dc2626)}.dsh-afm-approvalRationale{color:var(--dsw-alias-label-secondary)}.dsh-afm-approvalRationaleKey{color:var(--dsw-alias-label-tertiary)}.dsh-afm-approvalActions{justify-content:flex-end;gap:8px;padding:14px 16px;display:flex}.dsh-afm-approvalReject:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary);border-color:transparent}
button[aria-label*="Approve For Me"]>span:first-of-type::before{content:"";display:inline-block;width:12px;height:12px;margin-right:4px;vertical-align:-2px;background-color:currentColor;-webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M8 1.5 13 3.5v3.7c0 3.2-2.1 5.6-5 6.8-2.9-1.2-5-3.6-5-6.8V3.5Z' fill='none' stroke='black' stroke-width='1.6' stroke-linejoin='round'/%3E%3Cpath d='m5.5 7.5 1.7 1.7 3.3-3.4' fill='none' stroke='black' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M8 1.5 13 3.5v3.7c0 3.2-2.1 5.6-5 6.8-2.9-1.2-5-3.6-5-6.8V3.5Z' fill='none' stroke='black' stroke-width='1.6' stroke-linejoin='round'/%3E%3Cpath d='m5.5 7.5 1.7 1.7 3.3-3.4' fill='none' stroke='black' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");mask-size:100% 100%;-webkit-mask-size:100% 100%}
.dsh-afm-modeicon{flex:none;display:inline-flex;align-items:center;justify-content:center;margin-right:8px;width:16px;height:16px;color:inherit}`

const STYLE_TAG_ID = 'dsh-approve-for-me/styles'

function installCss() {
  if (typeof document === 'undefined') return
  if (document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_TAG_ID)}]`) !== null) return
  const tag = document.createElement('style')
  tag.dataset.plugin = 'dsh-approve-for-me'
  tag.dataset.pluginCss = STYLE_TAG_ID
  tag.textContent = CSS
  document.head.appendChild(tag)
}

export const name = 'approve-for-me'

interface ClientContext {
  get(name: string): unknown
  effect(callback: () => unknown, label?: string): unknown
}

interface SlotsFace {
  inject(key: string, callback: () => unknown): unknown
  register(options: object, component: unknown): unknown
}

export function apply(ctx: ClientContext) {
  const slots = ctx.get('slots') as SlotsFace | undefined
  if (slots === undefined) return
  const locale = ctx.get('locale') as { register(ns: string, dicts: Record<string, unknown>): unknown; bind(ns: string): (key: string) => string } | undefined
  let t: (key: string) => string = (key) => DICTS.zh[key as keyof Dict] ?? key
  if (locale !== undefined) {
    ctx.effect(() => locale.register(NS, DICTS) as unknown)
    try {
      t = locale.bind(NS)
    } catch {
      // keep the static fallback
    }
  }
  const connection = ctx.get('connection') as { api: ApiFace } | undefined
  if (connection === undefined) return
  installCss()
  const api = connection.api
  const tf = t

  // Review decision rows in the chat flow (durable command/run events).
  slots.inject('conversation.chat.commandview', () => slots.register({
    name: 'conversation.chat.commandview',
    key: REVIEW_COMMAND_NAME,
    locale: NS,
  }, ({ node }: { node: CommandNodeLike }) => <AfmReviewRow node={node} t={tf} />))

  // Accept Only escalation warning takeover (falls through to the shipped
  // ApprovalPanel whenever no matching escalated review exists).
  slots.inject('conversation.composer', () => slots.register({
    name: 'conversation.composer',
    select: selectAfmApproval,
    priority: 0,
    locale: NS,
  }, AfmApprovalPanel))

  // Settings page.
  slots.inject('settings.section', () => slots.register({
    name: 'settings.section',
    id: NS,
    order: 20,
    label: () => t('nav'),
    inject: () => ({ api, t: t as (key: keyof Dict) => string }),
  }, Section))

  // Icon enhancements: shield glyphs for the AFM nav row and mode-menu
  // entries (product DOM only — no shipped CSS/JS is touched). Debounced:
  // the chat mutates the DOM constantly while streaming, so one pass per
  // quiet window is enough.
  if (typeof document !== 'undefined') {
    let timer = 0
    const schedule = () => {
      if (timer !== 0) return
      timer = window.setTimeout(() => {
        timer = 0
        try {
          enhanceIconsOnce()
        } catch {
          // DOM drift must never break the plugin
        }
      }, 250)
    }
    const observer = new MutationObserver(() => schedule())
    observer.observe(document.documentElement, { childList: true, subtree: true })
    schedule()
    ctx.effect(() => {
      return () => {
        window.clearTimeout(timer)
        observer.disconnect()
      }
    })
  }
}
