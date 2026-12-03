import type {
  CustomFieldDefinition,
  CustomFieldObjectType,
  CustomFieldType,
  CustomFieldValue,
  PipelineKind,
  RecordTargetType,
} from '@kelpie/schemas'
import { useId, useState } from 'react'

import { useTimezone } from '../api/resources/account.ts'
import { useCompanies } from '../api/resources/companies.ts'
import { useCustomFields } from '../api/resources/customFields.ts'
import { useEvents } from '../api/resources/events.ts'
import { useLists } from '../api/resources/lists.ts'
import { useMembers } from '../api/resources/members.ts'
import { usePipelineStages } from '../api/resources/pipelineStages.ts'
import { useRoles } from '../api/resources/roles.ts'
import { formatDate } from '../lib/dates.ts'
import type { ParamField, ParamValue, ParamValues, PickedRecordType } from './bulkActionParams.ts'
import { ControlFor } from './CustomFieldsPanel.tsx'
import { EntitySearch } from './EntitySearch.tsx'
import type { SearchOption } from './EntitySearch.tsx'
import { TagInput } from './TagInput.tsx'

/**
 * The inputs for a bulk action's params, one per field, with the pickers the
 * rest of the app uses for the same values. Which field gets which input is
 * decided in `bulkActionParams.ts`.
 */

const inputClass =
  'mt-1 block w-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-[13px] text-ink outline-none focus:border-accent'

const labelClass = 'block text-[12px] font-medium text-ink-muted'

/** The `<option>` value for "no owner": a select cannot hold `null`. */
const NO_OWNER = '__none__'

/** Lists are few, and a picker that pages would hide some. The API's page maximum. */
const LIST_PAGE = 200

/** Custom fields per record type are few too. Read in the order the settings page sets. */
const FIELD_PAGE = 200

/**
 * `choice` is the text of the option picked in a select, such as a stage's
 * label for a stage id, so the confirm step can name it without a lookup.
 */
export type ParamChange = (name: string, value: ParamValue, choice?: string) => void

export interface BulkParamFieldsProps {
  readonly fields: readonly ParamField[]
  readonly values: ParamValues
  readonly onChange: ParamChange
}

type FieldChange = (value: ParamValue, choice?: string) => void

/** The visible text of the option a select now shows. */
function chosenText(select: HTMLSelectElement): string | undefined {
  return select.selectedOptions[0]?.textContent ?? undefined
}

export function BulkParamFields({ fields, values, onChange }: BulkParamFieldsProps): React.JSX.Element {
  return (
    <>
      {fields.map((field) => (
        <ParamInput
          key={field.name}
          field={field}
          value={values[field.name] ?? ''}
          values={values}
          onChange={(value, choice) => {
            onChange(field.name, value, choice)
          }}
          onFieldPicked={(initial) => {
            // A value chosen for one custom field may not fit the next.
            for (const other of fields) {
              if (other.kind === 'customValue' && other.fieldParam === field.name) {
                onChange(other.name, initial)
              }
            }
          }}
        />
      ))}
    </>
  )
}

function asString(value: ParamValue): string {
  return typeof value === 'string' ? value : ''
}

function ParamInput({
  field,
  value,
  values,
  onChange,
  onFieldPicked,
}: {
  readonly field: ParamField
  readonly value: ParamValue
  readonly values: ParamValues
  readonly onChange: FieldChange
  /** A custom field was picked. Its value starts again from `initial`. */
  readonly onFieldPicked: (initial: ParamValue) => void
}): React.JSX.Element {
  switch (field.kind) {
    case 'record':
      return <RecordInput label={field.label} recordType={field.recordType} value={asString(value)} onChange={onChange} />
    case 'customField':
      return (
        <CustomFieldInput
          label={field.label}
          objectType={field.objectType}
          value={asString(value)}
          onChange={(fieldId, choice, initial) => {
            onChange(fieldId, choice)
            onFieldPicked(initial)
          }}
        />
      )
    case 'customValue':
      return (
        <CustomValueInput
          label={field.label}
          objectType={field.objectType}
          fieldId={asString(values[field.fieldParam] ?? '')}
          value={value}
          onChange={onChange}
        />
      )
    case 'tags':
      return (
        <TagInput
          value={Array.isArray(value) ? value : []}
          onChange={onChange}
          targetType={field.tagType}
          size="md"
          label={field.label}
        />
      )
    case 'member':
      return <MemberInput label={field.label} nullable={field.nullable} value={value} onChange={onChange} />
    case 'stage':
      return <StageInput label={field.label} pipeline={field.pipeline} value={asString(value)} onChange={onChange} />
    case 'list':
      return <ListInput label={field.label} listType={field.listType} value={asString(value)} onChange={onChange} />
    case 'enum':
      return (
        <label className={labelClass}>
          {field.label}
          <select
            value={asString(value)}
            onChange={(event) => {
              onChange(event.target.value, chosenText(event.target))
            }}
            className={inputClass}
          >
            <option value="">Choose…</option>
            {field.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      )
    case 'boolean':
      return (
        <label className="inline-flex items-center gap-2 text-[13px] text-ink">
          <input
            type="checkbox"
            checked={value === true}
            onChange={(event) => {
              onChange(event.target.checked)
            }}
            className="h-3.5 w-3.5 rounded border-border text-accent focus:ring-accent"
          />
          {field.label}
        </label>
      )
    case 'date':
    case 'text':
    case 'number':
      return (
        <ClearableInput
          label={field.label}
          type={field.kind}
          nullable={field.nullable}
          value={value}
          onChange={onChange}
        />
      )
  }
}

/**
 * A text or date box. Where the field may be cleared, a checkbox says so
 * outright, so an empty box is never read as "clear it on every record".
 */
function ClearableInput({
  label,
  type,
  nullable,
  value,
  onChange,
}: {
  readonly label: string
  readonly type: 'date' | 'text' | 'number'
  readonly nullable: boolean
  readonly value: ParamValue
  readonly onChange: FieldChange
}): React.JSX.Element {
  const id = useId()
  const cleared = value === null

  return (
    <div>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <input
        id={id}
        type={type}
        value={asString(value)}
        disabled={cleared}
        onChange={(event) => {
          onChange(event.target.value)
        }}
        className={`${inputClass} disabled:opacity-50`}
      />
      {nullable && (
        <label className="mt-1.5 inline-flex items-center gap-2 text-[12px] text-ink-muted">
          <input
            type="checkbox"
            checked={cleared}
            onChange={(event) => {
              onChange(event.target.checked ? null : '')
            }}
            className="h-3.5 w-3.5 rounded border-border text-accent focus:ring-accent"
          />
          Clear {label.toLowerCase()} instead
        </label>
      )}
    </div>
  )
}

function MemberInput({
  label,
  nullable,
  value,
  onChange,
}: {
  readonly label: string
  readonly nullable: boolean
  readonly value: ParamValue
  readonly onChange: FieldChange
}): React.JSX.Element {
  const members = useMembers()

  return (
    <label className={labelClass}>
      {label}
      <select
        value={value === null ? NO_OWNER : asString(value)}
        onChange={(event) => {
          onChange(event.target.value === NO_OWNER ? null : event.target.value, chosenText(event.target))
        }}
        className={inputClass}
      >
        <option value="">{members.isLoading ? 'Loading…' : 'Choose…'}</option>
        {nullable && <option value={NO_OWNER}>No owner</option>}
        {members.members.map((member) => (
          <option key={member.id} value={member.id}>
            {member.name}
          </option>
        ))}
      </select>
    </label>
  )
}

function StageInput({
  label,
  pipeline,
  value,
  onChange,
}: {
  readonly label: string
  readonly pipeline: PipelineKind
  readonly value: string
  readonly onChange: FieldChange
}): React.JSX.Element {
  const stages = usePipelineStages(pipeline)
  const ordered = [...stages.records].sort((left, right) => left.sortOrder - right.sortOrder)

  return (
    <label className={labelClass}>
      {label}
      <select
        value={value}
        onChange={(event) => {
          onChange(event.target.value, chosenText(event.target))
        }}
        className={inputClass}
      >
        <option value="">{stages.isLoading ? 'Loading…' : 'Choose…'}</option>
        {ordered.map((stage) => (
          <option key={stage.id} value={stage.id}>
            {stage.label}
          </option>
        ))}
      </select>
    </label>
  )
}

function ListInput({
  label,
  listType,
  value,
  onChange,
}: {
  readonly label: string
  readonly listType: RecordTargetType
  readonly value: string
  readonly onChange: FieldChange
}): React.JSX.Element {
  const lists = useLists({ targetType: listType, limit: LIST_PAGE })

  return (
    <label className={labelClass}>
      {label}
      <select
        value={value}
        onChange={(event) => {
          onChange(event.target.value, chosenText(event.target))
        }}
        className={inputClass}
      >
        <option value="">{lists.isLoading ? 'Loading…' : 'Choose…'}</option>
        {lists.records.map((list) => (
          <option key={list.id} value={list.id}>
            {list.name}
          </option>
        ))}
      </select>
      {!lists.isLoading && lists.records.length === 0 && (
        <span className="mt-1 block text-[11px] text-ink-faint">No lists hold this type of record yet.</span>
      )}
    </label>
  )
}

/** The search each picked record type runs, as options for the picker. */
function useRecordOptions(recordType: PickedRecordType, term: string | undefined): readonly SearchOption[] {
  // Each hook runs on every render, as hooks must; only the one in use is enabled.
  const events = useEvents({ term }, { enabled: recordType === 'event' })
  const roles = useRoles({ term }, { enabled: recordType === 'role' })
  const companies = useCompanies({ term }, { enabled: recordType === 'company' })
  const timezone = useTimezone()

  switch (recordType) {
    case 'event':
      return events.records.map((event) => ({ id: event.id, label: event.name, meta: formatDate(event.startsAt, timezone) }))
    case 'role':
      return roles.records.map((role) => ({ id: role.id, label: role.title }))
    case 'company':
      return companies.records.map((company) => ({
        id: company.id,
        label: company.name,
        meta: company.domain ?? undefined,
      }))
  }
}

const RECORD_PLACEHOLDER: Readonly<Record<PickedRecordType, string>> = {
  event: 'Search events…',
  role: 'Search roles…',
  company: 'Search companies…',
}

/** One event, role or company, found by a server-side search. */
function RecordInput({
  label,
  recordType,
  value,
  onChange,
}: {
  readonly label: string
  readonly recordType: PickedRecordType
  readonly value: string
  readonly onChange: FieldChange
}): React.JSX.Element {
  const [search, setSearch] = useState('')
  const term = search.trim().length > 0 ? search.trim() : undefined
  const options = useRecordOptions(recordType, term)

  return (
    <div>
      <span className={labelClass}>{label}</span>
      <EntitySearch
        options={options}
        value={value}
        onChange={(id) => {
          onChange(id, options.find((option) => option.id === id)?.label)
        }}
        onQueryChange={setSearch}
        placeholder={RECORD_PLACEHOLDER[recordType]}
        size="md"
        className="mt-1"
      />
    </div>
  )
}

/** The value a newly picked field starts from. A checkbox has no "not chosen". */
function initialCustomValue(type: CustomFieldType | undefined): ParamValue {
  return type === 'checkbox' ? false : ''
}

/** The custom fields of one record type, in their settings order. */
function useFieldDefinitions(objectType: CustomFieldObjectType): {
  readonly definitions: readonly CustomFieldDefinition[]
  readonly isLoading: boolean
} {
  const fields = useCustomFields({ objectType, sort: 'sort_order', limit: FIELD_PAGE })

  return { definitions: fields.records, isLoading: fields.isLoading }
}

function CustomFieldInput({
  label,
  objectType,
  value,
  onChange,
}: {
  readonly label: string
  readonly objectType: CustomFieldObjectType
  readonly value: string
  readonly onChange: (fieldId: string, choice: string | undefined, initial: ParamValue) => void
}): React.JSX.Element {
  const { definitions, isLoading } = useFieldDefinitions(objectType)

  return (
    <label className={labelClass}>
      {label}
      <select
        value={value}
        onChange={(event) => {
          const definition = definitions.find((candidate) => candidate.id === event.target.value)

          onChange(event.target.value, chosenText(event.target), initialCustomValue(definition?.type as CustomFieldType))
        }}
        className={inputClass}
      >
        <option value="">{isLoading ? 'Loading…' : 'Choose…'}</option>
        {definitions.map((definition) => (
          <option key={definition.id} value={definition.id}>
            {definition.label}
          </option>
        ))}
      </select>
      {!isLoading && definitions.length === 0 && (
        <span className="mt-1 block text-[11px] text-ink-faint">This type of record has no custom fields yet.</span>
      )}
    </label>
  )
}

/** How the confirm step names a value the select text cannot give. */
function customValueChoice(value: CustomFieldValue): string | undefined {
  if (typeof value === 'object' && !Array.isArray(value) && 'amountCents' in value) {
    return `${(value.amountCents / 100).toFixed(2)} ${value.currency}`
  }

  return undefined
}

/** The chosen field's own input, as a record page shows it. */
function CustomValueInput({
  label,
  objectType,
  fieldId,
  value,
  onChange,
}: {
  readonly label: string
  readonly objectType: CustomFieldObjectType
  readonly fieldId: string
  readonly value: ParamValue
  readonly onChange: FieldChange
}): React.JSX.Element {
  const { definitions } = useFieldDefinitions(objectType)
  const definition = definitions.find((candidate) => candidate.id === fieldId)

  return (
    <div>
      <span className={labelClass}>{label}</span>
      {definition === undefined ? (
        <p className="mt-1 text-[12px] text-ink-faint">Choose a field first.</p>
      ) : (
        <div className="mt-1 text-[13px] text-ink">
          <ControlFor
            definition={definition}
            type={definition.type as CustomFieldType}
            value={value === null || value === '' ? undefined : value}
            onChange={(next) => {
              onChange(next, next === null ? undefined : customValueChoice(next))
            }}
          />
          {value === null && (
            <p className="mt-1 text-[11px] text-ink-muted">
              {definition.label} will be cleared on every record.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
