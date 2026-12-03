import type { ParamField } from './bulkActionParams.ts'

/**
 * The sentence the confirm step shows: what will happen, to how many
 * records, with the values chosen. "Add tags bulk-test to 68 people."
 * "Move 1 deal to Negotiation."
 *
 * Core's actions get a sentence of their own. Any other action names its
 * label, the count and each param, so a module's action reads plainly too.
 * Values come from what the reader saw: a select's option text, never an id.
 */

export interface RunSummaryInput {
  readonly actionKey: string
  readonly actionLabel: string
  readonly fields: readonly ParamField[]
  readonly params: Readonly<Record<string, unknown>>
  /** The option text each select showed when it was picked, by param name. */
  readonly choices: Readonly<Record<string, string>>
  /** "68 people", "1 deal". */
  readonly records: string
}

function displayOf(field: ParamField, raw: unknown, choices: Readonly<Record<string, string>>): string {
  if (raw === null) {
    return field.kind === 'member' ? 'no owner' : 'nothing (cleared)'
  }

  if (Array.isArray(raw)) {
    return raw.map(String).join(', ')
  }

  if (typeof raw === 'boolean') {
    return raw ? 'yes' : 'no'
  }

  return choices[field.name] ?? String(raw)
}

function valueOf(input: RunSummaryInput, name: string): string {
  const field = input.fields.find((candidate) => candidate.name === name)

  return field === undefined ? '' : displayOf(field, input.params[name], input.choices)
}

export function runSummary(input: RunSummaryInput): string {
  const { actionKey, records } = input

  switch (actionKey) {
    case 'core.add_tags':
      return `Add tags ${valueOf(input, 'tags')} to ${records}.`
    case 'core.remove_tags':
      return `Remove tags ${valueOf(input, 'tags')} from ${records}.`
    case 'core.add_to_list':
      return `Add ${records} to ${valueOf(input, 'list_id')}.`
    case 'core.remove_from_list':
      return `Remove ${records} from ${valueOf(input, 'list_id')}.`
    case 'core.set_owner':
      return `Change the owner of ${records} to ${valueOf(input, 'owner_id')}.`
    case 'core.delete':
      return `Delete ${records}.`
    case 'core.set_custom_field':
      return `Set ${valueOf(input, 'field_id')} to ${valueOf(input, 'value')} for ${records}.`
    case 'core.export':
      return `Export ${records} to a CSV file.`
    case 'events.invite':
      return `Invite ${records} to ${valueOf(input, 'event_id')}.`
    case 'hiring.add_candidate':
      return `Add ${records} as candidates for ${valueOf(input, 'role_id')}.`
    case 'positions.add_to_company':
      return `Add ${records} to ${valueOf(input, 'company_id')} as ${valueOf(input, 'title')}.`
    case 'plans.add_item':
      return 'owner_id' in input.params
        ? `Add the plan item "${valueOf(input, 'title')}", due ${valueOf(input, 'date')} and owned by ${valueOf(input, 'owner_id')}, to ${records}.`
        : `Add the plan item "${valueOf(input, 'title')}", due ${valueOf(input, 'date')}, to ${records}.`
    case 'enquiries.convert_to_deal':
      return `Convert ${records} to deals.`
    default:
      break
  }

  if (actionKey.endsWith('.move_stage') && 'stage_id' in input.params) {
    return `Move ${records} to ${valueOf(input, 'stage_id')}.`
  }

  const given = input.fields.filter((field) => field.name in input.params)

  if (given.length === 0) {
    return `${input.actionLabel}: ${records}.`
  }

  // "Set relationship warmth to warm for 2 people."
  const only = given.length === 1 ? given[0] : undefined

  if (only !== undefined && input.actionLabel.startsWith('Set ')) {
    return `${input.actionLabel} to ${displayOf(only, input.params[only.name], input.choices)} for ${records}.`
  }

  const values = given
    .map((field) => `${field.label} ${displayOf(field, input.params[field.name], input.choices)}`)
    .join(', ')

  return `${input.actionLabel} for ${records}: ${values}.`
}
