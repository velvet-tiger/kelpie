import {
  CUSTOM_FIELD_OBJECT_TYPES,
  EVENT_STATUS_LABELS,
  RECORD_TARGET_TYPES,
  TAG_TARGET_TYPES,
  customFieldValuesBody,
} from '@kelpie/schemas'
import type {
  BulkActionCatalogEntry,
  BulkActionTargetType,
  CustomFieldObjectType,
  CustomFieldValue,
  PipelineKind,
  RecordTargetType,
  TagTargetType,
} from '@kelpie/schemas'

import { labelize } from '../pages/fields.ts'

/**
 * How the form for a bulk action's params is drawn.
 *
 * The catalog gives each action's params as JSON Schema. Core's own params
 * are drawn from a small table keyed by param name: a name such as
 * `owner_id` or `stage_id` already says which of the app's pickers it needs,
 * and a picker is what a person expects, not a raw text box for an id. The
 * schema still decides what the table cannot know: the values of an enum,
 * and whether a field may be cleared.
 *
 * A param the table does not know, such as one a module's action adds, is
 * drawn from its schema alone: a string, an enum, a boolean, a number, or a
 * date by `format`. An action is left out of the menu only when one of its
 * params is a shape none of these fit, such as an object, an array other
 * than core's tags, or a known param whose schema has the wrong shape.
 *
 * `field_id` and `value` are a pair: a custom field, then a value that fits
 * that field's type. `value` is only read as a custom field value when its
 * schema allows the several shapes one can take; a module's plain `value`
 * param is drawn from its schema like any other.
 */

type ParamKind =
  | 'tags'
  | 'member'
  | 'stage'
  | 'list'
  | 'date'
  | 'text'
  | 'enum'
  | 'boolean'
  | 'record'
  | 'customField'
  | 'customValue'

/** The records a param can name by id and pick through a search. */
export type PickedRecordType = 'event' | 'role' | 'company'

interface ParamSpec {
  readonly kind: ParamKind
  readonly label: string
  readonly recordType?: PickedRecordType
}

const PARAM_SPECS: Readonly<Record<string, ParamSpec>> = {
  tags: { kind: 'tags', label: 'Tags' },
  owner_id: { kind: 'member', label: 'Owner' },
  stage_id: { kind: 'stage', label: 'Stage' },
  list_id: { kind: 'list', label: 'List' },
  event_id: { kind: 'record', label: 'Event', recordType: 'event' },
  role_id: { kind: 'record', label: 'Role', recordType: 'role' },
  company_id: { kind: 'record', label: 'Company', recordType: 'company' },
  field_id: { kind: 'customField', label: 'Field' },
  value: { kind: 'customValue', label: 'Value' },
  expected_close: { kind: 'date', label: 'Expected close' },
  next_touchpoint: { kind: 'date', label: 'Next touchpoint' },
  // A plan item's date: the server checks it with a pattern, not `format: date`.
  date: { kind: 'date', label: 'Date' },
  title: { kind: 'text', label: 'Title' },
  relationship: { kind: 'enum', label: 'Relationship warmth' },
  influence: { kind: 'enum', label: 'Influence' },
  preferred_channel: { kind: 'enum', label: 'Preferred channel' },
  stage: { kind: 'enum', label: 'Stage' },
  account_type: { kind: 'enum', label: 'Account type' },
  icp_fit: { kind: 'enum', label: 'ICP fit' },
  status: { kind: 'enum', label: 'Status' },
  do_not_contact: { kind: 'boolean', label: 'Do not contact' },
  industry: { kind: 'text', label: 'Industry' },
  kind: { kind: 'text', label: 'Kind' },
  pass_reason: { kind: 'text', label: 'Pass reason' },
}

/** Enum labels the UI already shows elsewhere, by `type.param`. Others are labelized. */
const ENUM_LABELS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'event.status': EVENT_STATUS_LABELS,
}

const PIPELINE_OF: Partial<Readonly<Record<BulkActionTargetType, PipelineKind>>> = {
  deal: 'deal',
  opportunity: 'opportunity',
  partnership: 'partnership',
  raise: 'raise',
  enquiry: 'enquiry',
}

export interface EnumOption {
  readonly value: string
  readonly label: string
}

interface FieldBase {
  readonly name: string
  readonly label: string
  /** Set when the schema does not require the param. Left empty, it is not sent. */
  readonly optional?: true
}

export type ParamField =
  | (FieldBase & { readonly kind: 'tags'; readonly tagType: TagTargetType })
  | (FieldBase & { readonly kind: 'member'; readonly nullable: boolean })
  | (FieldBase & { readonly kind: 'stage'; readonly pipeline: PipelineKind })
  | (FieldBase & { readonly kind: 'list'; readonly listType: RecordTargetType })
  | (FieldBase & { readonly kind: 'date'; readonly nullable: boolean })
  | (FieldBase & { readonly kind: 'text'; readonly nullable: boolean })
  | (FieldBase & { readonly kind: 'enum'; readonly options: readonly EnumOption[] })
  | (FieldBase & { readonly kind: 'boolean' })
  | (FieldBase & { readonly kind: 'number'; readonly integer: boolean; readonly nullable: boolean })
  | (FieldBase & { readonly kind: 'record'; readonly recordType: PickedRecordType })
  | (FieldBase & { readonly kind: 'customField'; readonly objectType: CustomFieldObjectType })
  | (FieldBase & {
      readonly kind: 'customValue'
      readonly objectType: CustomFieldObjectType
      /** The param that names the field this value is for. */
      readonly fieldParam: string
    })

/**
 * What a field holds while the form is open. `''` and an empty list are
 * "not chosen yet". `null` is "clear this field", offered only where the
 * schema allows null. A custom field value can also be a number or a
 * currency amount.
 */
export type ParamValue = CustomFieldValue | null

export type ParamValues = Readonly<Record<string, ParamValue>>

type JsonSchema = Readonly<Record<string, unknown>>

function isSchema(value: unknown): value is JsonSchema {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The non-null shapes a property allows, and whether it allows null. */
function variantsOf(property: JsonSchema): { readonly core: readonly JsonSchema[]; readonly nullable: boolean } {
  const all = Array.isArray(property.anyOf) ? property.anyOf.filter(isSchema) : [property]

  return {
    core: all.filter((variant) => variant.type !== 'null'),
    nullable: all.some((variant) => variant.type === 'null'),
  }
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isTagType(targetType: BulkActionTargetType): targetType is TagTargetType {
  return (TAG_TARGET_TYPES as readonly string[]).includes(targetType)
}

function isRecordType(targetType: BulkActionTargetType): targetType is RecordTargetType {
  return (RECORD_TARGET_TYPES as readonly string[]).includes(targetType)
}

function isCustomFieldType(targetType: BulkActionTargetType): targetType is CustomFieldObjectType {
  return (CUSTOM_FIELD_OBJECT_TYPES as readonly string[]).includes(targetType)
}

/** The param a `customValue` field reads its field from. */
const CUSTOM_FIELD_PARAM = 'field_id'

function fieldFor(
  name: string,
  property: JsonSchema,
  targetType: BulkActionTargetType,
): ParamField | undefined {
  const spec = PARAM_SPECS[name]
  const { core, nullable } = variantsOf(property)
  const shape = core.length === 1 ? core[0] : undefined

  // A custom field value is a union of every shape a field can hold. Zod
  // writes `union.nullable()` as a union nested in one with null.
  const isUnion = core.length > 1 || (shape !== undefined && Array.isArray(shape.anyOf))

  if (spec?.kind === 'customValue' && isUnion) {
    return nullable && isCustomFieldType(targetType)
      ? { name, label: spec.label, kind: 'customValue', objectType: targetType, fieldParam: CUSTOM_FIELD_PARAM }
      : undefined
  }

  if (shape === undefined) {
    return undefined
  }

  if (spec === undefined || spec.kind === 'customValue') {
    return genericField(name, shape, nullable)
  }

  const base = { name, label: spec.label }
  const isString = shape.type === 'string'

  switch (spec.kind) {
    case 'tags': {
      const items = isSchema(shape.items) ? shape.items : undefined

      return shape.type === 'array' && items?.type === 'string' && !nullable && isTagType(targetType)
        ? { ...base, kind: 'tags', tagType: targetType }
        : undefined
    }
    case 'member':
      return isString ? { ...base, kind: 'member', nullable } : undefined
    case 'stage': {
      const pipeline = PIPELINE_OF[targetType]

      return isString && !nullable && pipeline !== undefined ? { ...base, kind: 'stage', pipeline } : undefined
    }
    case 'list':
      return isString && !nullable && isRecordType(targetType)
        ? { ...base, kind: 'list', listType: targetType }
        : undefined
    case 'date':
      return isString ? { ...base, kind: 'date', nullable } : undefined
    case 'text':
      return isString && shape.enum === undefined ? { ...base, kind: 'text', nullable } : undefined
    case 'enum': {
      if (!isString || nullable || !isStringArray(shape.enum)) {
        return undefined
      }

      const labels = ENUM_LABELS[`${targetType}.${name}`] ?? {}

      return {
        ...base,
        kind: 'enum',
        options: shape.enum.map((value) => ({ value, label: labels[value] ?? labelize(value) })),
      }
    }
    case 'boolean':
      return shape.type === 'boolean' && !nullable ? { ...base, kind: 'boolean' } : undefined
    case 'record':
      return isString && !nullable && spec.recordType !== undefined
        ? { ...base, kind: 'record', recordType: spec.recordType }
        : undefined
    case 'customField':
      return isString && !nullable && isCustomFieldType(targetType)
        ? { ...base, kind: 'customField', objectType: targetType }
        : undefined
  }
}

/** `audience_id` reads as "Audience id". A schema `title` wins when the module gave one. */
function genericLabel(name: string, shape: JsonSchema): string {
  if (typeof shape.title === 'string' && shape.title.length > 0) {
    return shape.title
  }

  const words = labelize(name)

  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** A param core does not know, drawn from its JSON Schema alone. */
function genericField(name: string, shape: JsonSchema, nullable: boolean): ParamField | undefined {
  const base = { name, label: genericLabel(name, shape) }

  switch (shape.type) {
    case 'string':
      if (shape.enum !== undefined) {
        return isStringArray(shape.enum) && !nullable
          ? {
              ...base,
              kind: 'enum',
              options: shape.enum.map((value) => ({ value, label: labelize(value) })),
            }
          : undefined
      }

      return shape.format === 'date'
        ? { ...base, kind: 'date', nullable }
        : { ...base, kind: 'text', nullable }
    case 'boolean':
      return nullable ? undefined : { ...base, kind: 'boolean' }
    case 'number':
    case 'integer':
      return { ...base, kind: 'number', integer: shape.type === 'integer', nullable }
    default:
      return undefined
  }
}

/**
 * The form fields for an action's params, or undefined when the UI cannot
 * draw one of them. An action with no params has no fields.
 */
export function paramFieldsFor(
  entry: BulkActionCatalogEntry,
  targetType: BulkActionTargetType,
): readonly ParamField[] | undefined {
  const schema = entry.paramsSchema

  if (schema.type !== 'object') {
    return undefined
  }

  const properties = isSchema(schema.properties) ? schema.properties : {}
  const required = isStringArray(schema.required) ? schema.required : []
  const fields: ParamField[] = []

  for (const [name, property] of Object.entries(properties)) {
    const field = isSchema(property) ? fieldFor(name, property, targetType) : undefined

    if (field === undefined) {
      return undefined
    }

    fields.push(required.includes(name) ? field : { ...field, optional: true })
  }

  // A value for a custom field cannot be drawn without the field it is for.
  const orphanValue = fields.some(
    (field) =>
      field.kind === 'customValue' &&
      !fields.some((other) => other.kind === 'customField' && other.name === field.fieldParam),
  )

  return orphanValue ? undefined : fields
}

/** Every field starts unchosen, except a checkbox, which has no third state. */
export function initialParamValues(fields: readonly ParamField[]): ParamValues {
  return Object.fromEntries(
    fields.map((field): [string, ParamValue] => [
      field.name,
      field.kind === 'tags' ? [] : field.kind === 'boolean' ? false : '',
    ]),
  )
}

/** The params to send, or undefined while a required field is still empty. */
export function paramsFromValues(
  fields: readonly ParamField[],
  values: ParamValues,
): Readonly<Record<string, unknown>> | undefined {
  const params: Record<string, unknown> = {}

  for (const field of fields) {
    const value = values[field.name]

    if (field.kind === 'customValue') {
      // Null clears the field on every record. `''` is "not chosen yet".
      if (value === undefined || value === '') return undefined
      params[field.name] = customFieldValuesBody({ [field.name]: value })[field.name]
      continue
    }

    if (value === null && 'nullable' in field && field.nullable) {
      params[field.name] = null
      continue
    }

    const empty =
      value === undefined || (typeof value === 'string' && value.trim().length === 0) || (Array.isArray(value) && value.length === 0)

    if (empty && field.optional === true) {
      continue
    }

    if (field.kind === 'boolean') {
      if (typeof value !== 'boolean') return undefined
      params[field.name] = value
      continue
    }

    if (field.kind === 'tags') {
      if (!Array.isArray(value) || value.length === 0) return undefined
      params[field.name] = value
      continue
    }

    if (typeof value !== 'string' || value.trim().length === 0) {
      return undefined
    }

    if (field.kind === 'number') {
      const number = Number(value)

      if (!Number.isFinite(number) || (field.integer && !Number.isInteger(number))) return undefined
      params[field.name] = number
      continue
    }

    params[field.name] = field.kind === 'text' ? value.trim() : value
  }

  return params
}
