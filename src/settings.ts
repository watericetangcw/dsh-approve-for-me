/**
 * Reviewer settings namespace: which provider/model/reasoning effort the
 * reviewer runs on. All fields optional — an unconfigured section means the
 * feature falls back to manual approval (never fail-open, never a hard
 * dependency).
 *
 * @module dsh-approve-for-me/settings
 */

import z from '@deepseek-ai/schemastery'
import { settingsNamespace } from '@deepseek-ai/dsh-settings'
import type { ReviewerSelection } from './reviewer/review'

export const REVIEWER_SETTINGS_NAMESPACE = settingsNamespace('approve-for-me')

export interface ReviewerSettings {
  provider?: string | null
  model?: string | null
  reasoningEffort?: string | null
}

export const REVIEWER_SETTINGS_SCHEMA = z.object({
  provider: z.string(),
  model: z.string(),
  reasoningEffort: z.string(),
})

/** Project resolved settings onto a callable selection, or undefined. */
export function toSelection(value: ReviewerSettings): ReviewerSelection | undefined {
  const provider = value.provider?.trim()
  const model = value.model?.trim()
  if (provider === undefined || provider === '' || model === undefined || model === '') return undefined
  const effort = value.reasoningEffort?.trim()
  return {
    provider,
    model,
    ...effort === undefined || effort === '' ? {} : { reasoningEffort: effort },
  }
}
