import { RECORD_TARGET_TYPE_LABELS } from '@kelpie/schemas'
import type { ListMember, RecordTargetType } from '@kelpie/schemas'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { usePatch } from '../api/resource.ts'
import type { PatchResult } from '../api/resource.ts'
import { useCompanies } from '../api/resources/companies.ts'
import { useDeals } from '../api/resources/deals.ts'
import { useTimezone } from '../api/resources/account.ts'
import { useDeleteList, useList, useListStats, useUpdateList } from '../api/resources/lists.ts'
import {
  useAddListMember,
  useListMembers,
  useRemoveListMember,
} from '../api/resources/listMembers.ts'
import { useEnquiries } from '../api/resources/enquiries.ts'
import { useEvents } from '../api/resources/events.ts'
import { useOpportunities } from '../api/resources/opportunities.ts'
import { usePartnerships } from '../api/resources/partnerships.ts'
import { usePeople } from '../api/resources/people.ts'
import { useRaises } from '../api/resources/raises.ts'
import { BulkActions } from '../components/BulkActions.tsx'
import type { BulkActionPreset, RecordNoun } from '../components/BulkActions.tsx'
import { Chip } from '../components/Chip.tsx'
import { CardSelectionHeader, RowCheckbox } from '../components/DataTable.tsx'
import { DeleteRecord } from '../components/DeleteRecord.tsx'
import { EntitySearch } from '../components/EntitySearch.tsx'
import type { SearchOption } from '../components/EntitySearch.tsx'
import { InlineEdit } from '../components/InlineEdit.tsx'
import { Paginator } from '../components/Paginator.tsx'
import { ErrorPanel, LoadingPanel, NotFoundPanel } from '../components/QueryState.tsx'
import { SectionHeader } from '../components/SectionHeader.tsx'
import { useBulkSelection } from '../lib/bulkSelection.ts'
import { formatRelativeTime } from '../lib/dates.ts'
import type { List, ListInput } from '@kelpie/schemas'

/**
 * One list, and the records on it.
 *
 * The type is fixed at creation, so the header shows it as a badge and the
 * member picker below dispatches on it: a `person` list picks from people, a
 * `company` list from companies, and so on. A candidate list has no picker in
 * v1 because candidates carry no name of their own; add candidacies from the
 * hiring pages.
 */
export function ListDetail(): React.JSX.Element {
  const { id } = useParams()
  const navigate = useNavigate()
  const { record, isLoading, isNotFound, error } = useList(id)
  const deleteList = useDeleteList()

  if (isNotFound) {
    return <NotFoundPanel label="List" backTo="/lists" />
  }

  if (error !== null) {
    return <ErrorPanel error={error} />
  }

  if (isLoading || record === undefined || id === undefined) {
    return <LoadingPanel label="Loading list…" />
  }

  return (
    <div className="animate-fade-in mx-auto max-w-4xl">
      <Link
        to="/lists"
        className="mb-4 inline-flex text-[12px] font-medium text-ink-muted transition hover:text-accent"
      >
        ← Lists
      </Link>

      {/* On a phone the controls go under the heading, so a long title keeps
          the full width and does not break over several lines. */}
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <ListHeading list={record} />
        <div className="flex flex-wrap items-center gap-3">
          <Chip>{RECORD_TARGET_TYPE_LABELS[record.targetType]}</Chip>
          <DeleteRecord
            recordLabel="List"
            recordName={record.name}
            isPending={deleteList.isPending}
            error={deleteList.error}
            onConfirm={() => {
              deleteList
                .runAsync(record.id)
                .then(() => navigate('/lists'))
                .catch(() => undefined)
            }}
          />
        </div>
      </div>

      <ListDescription list={record} />

      <ListStatsRow listId={record.id} />

      <ListMembers listId={record.id} listName={record.name} targetType={record.targetType} />
    </div>
  )
}

function useListPatch(list: List): PatchResult<ListInput> {
  return usePatch(useUpdateList, list)
}

function ListHeading({ list }: { readonly list: List }): React.JSX.Element {
  const { patch, error } = useListPatch(list)

  return (
    <div className="min-w-[12rem] flex-1">
      {error !== null && (
        <div className="mb-2">
          <ErrorPanel error={error} />
        </div>
      )}
      <InlineEdit
        value={list.name}
        onChange={(name) => {
          patch({ name })
        }}
        displayClassName="text-[22px] font-semibold tracking-tight text-ink not-italic"
        emptyLabel="Untitled list"
      />
    </div>
  )
}

function ListDescription({ list }: { readonly list: List }): React.JSX.Element {
  const { patch, error } = useListPatch(list)

  return (
    <div className="mb-6">
      {error !== null && (
        <div className="mb-2">
          <ErrorPanel error={error} />
        </div>
      )}
      <InlineEdit
        value={list.description ?? ''}
        onChange={(description) => {
          patch({ description: description.length > 0 ? description : null })
        }}
        displayClassName="text-[13px] text-ink-muted not-italic"
        emptyLabel="Add a description"
        multiline
      />
    </div>
  )
}

/**
 * Totals for the whole list, above the paged members. A failed read shows the
 * error in place of the tiles; the members below still load on their own.
 */
function ListStatsRow({ listId }: { readonly listId: string }): React.JSX.Element | null {
  const { stats, isLoading, error } = useListStats(listId)
  const timezone = useTimezone()

  if (error !== null) {
    return (
      <div className="mb-6">
        <ErrorPanel error={error} />
      </div>
    )
  }

  if (isLoading || stats === undefined) {
    return null
  }

  return (
    <dl className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
      <StatTile label="Members" value={String(stats.memberCount)} />
      <StatTile label="Added in the last 30 days" value={String(stats.addedLast30Days)} />
      <StatTile
        label="Last added"
        value={stats.lastAddedAt === null ? 'Never' : formatRelativeTime(stats.lastAddedAt, timezone)}
      />
    </dl>
  )
}

function StatTile({
  label,
  value,
}: {
  readonly label: string
  readonly value: string
}): React.JSX.Element {
  return (
    <div className="rounded-md border border-border bg-surface-raised px-4 py-3">
      <dt className="text-[11px] font-medium text-ink-faint">{label}</dt>
      <dd className="mt-1 text-[20px] font-semibold tracking-tight text-ink">{value}</dd>
    </div>
  )
}

/** The action that takes records off a list, fixed to this one on its page. */
const REMOVE_FROM_LIST = 'core.remove_from_list'

/** No filter: no list `GET` of a record type filters by list membership. */
const NO_FILTER = {}

/** How the action bar counts a list's records: "3 people selected". */
const MEMBER_NOUNS: Readonly<Record<RecordTargetType, RecordNoun>> = {
  person: { one: 'person', many: 'people' },
  company: { one: 'company', many: 'companies' },
  deal: { one: 'deal', many: 'deals' },
  opportunity: { one: 'opportunity', many: 'opportunities' },
  partnership: { one: 'partnership', many: 'partnerships' },
  raise: { one: 'raise', many: 'raises' },
  enquiry: { one: 'enquiry', many: 'enquiries' },
  candidate: { one: 'candidate', many: 'candidates' },
  event: { one: 'event', many: 'events' },
  attendance: { one: 'attendance', many: 'attendances' },
}

function ListMembers({
  listId,
  listName,
  targetType,
}: {
  readonly listId: string
  readonly listName: string
  readonly targetType: RecordTargetType
}): React.JSX.Element {
  const members = useListMembers(listId)
  const addMember = useAddListMember()
  const [adding, setAdding] = useState(false)
  // A bulk job runs on the records, so the selection holds their ids, not the memberships'.
  const bulk = useBulkSelection({ filter: NO_FILTER })
  const pageIds = members.records.map((member) => member.targetId)
  const presets: Readonly<Record<string, BulkActionPreset>> = {
    [REMOVE_FROM_LIST]: {
      label: 'Remove from this list',
      params: { list_id: listId },
      choices: { list_id: listName },
    },
  }

  const attached = new Set(members.records.map((member) => member.targetId))

  function add(targetId: string): void {
    if (attached.has(targetId)) {
      return
    }

    addMember.run({ listId, input: { targetType, targetId } })
    setAdding(false)
  }

  return (
    <section>
      <SectionHeader
        title="Members"
        onAdd={() => {
          setAdding((current) => !current)
        }}
        addLabel={`Add ${RECORD_TARGET_TYPE_LABELS[targetType].toLowerCase()}`}
      />

      {/* The record type's own actions, with "Remove from this list" among
          them. "Select all that match" is not offered: it would select every
          record of the type, since no filter narrows a type to one list. */}
      <BulkActions
        targetType={targetType}
        selection={bulk}
        pageIds={pageIds}
        hasNextPage={false}
        noun={MEMBER_NOUNS[targetType]}
        presets={presets}
      />

      {adding && (
        <div className="mb-3 flex gap-2">
          <div className="min-w-0 flex-1">
            <MemberPicker
              targetType={targetType}
              attached={attached}
              onPick={add}
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setAdding(false)
            }}
            className="shrink-0 rounded-md px-2.5 py-1.5 text-[12px] font-medium text-ink-muted hover:text-ink"
          >
            Cancel
          </button>
        </div>
      )}

      {addMember.error !== null && (
        <div className="mb-3">
          <ErrorPanel error={addMember.error} />
        </div>
      )}
      {members.error !== null && <ErrorPanel error={members.error} />}

      {members.isLoading ? (
        <LoadingPanel label="Loading members…" />
      ) : members.records.length === 0 && !adding ? (
        <p className="text-[13px] text-ink-faint">No members yet.</p>
      ) : (
        <>
          <Paginator list={members} placement="top" />
          {pageIds.length > 0 && (
            <CardSelectionHeader ids={pageIds} isSelected={bulk.isSelected} onTogglePage={bulk.onTogglePage} />
          )}
          <ul className="overflow-hidden rounded-md border border-border">
            {members.records.map((member) => (
              <MemberRow
                key={member.id}
                listId={listId}
                member={member}
                selected={bulk.isSelected(member.targetId)}
                onToggle={() => {
                  bulk.onToggle(member.targetId)
                }}
              />
            ))}
          </ul>
        </>
      )}

      <Paginator list={members} />
    </section>
  )
}

function MemberRow({
  listId,
  member,
  selected,
  onToggle,
}: {
  readonly listId: string
  readonly member: ListMember
  readonly selected: boolean
  readonly onToggle: () => void
}): React.JSX.Element {
  const remove = useRemoveListMember()

  return (
    <li className={`border-b border-border px-4 py-3 last:border-0 ${selected ? 'bg-accent-soft/40' : ''}`}>
      <div className="flex flex-wrap items-center gap-3">
        <RowCheckbox label={member.targetName ?? member.targetId} checked={selected} onToggle={onToggle} />
        <Link
          to={detailPathFor(member.targetType, member.targetId)}
          className="text-left text-[13px] font-medium text-ink hover:text-accent"
        >
          {member.targetName ?? member.targetId}
        </Link>
        <button
          type="button"
          onClick={() => {
            remove.run({ listId, id: member.id })
          }}
          className="ml-auto text-[11px] font-medium text-danger hover:underline"
        >
          Remove
        </button>
      </div>

      {remove.error !== null && (
        <div className="mt-2">
          <ErrorPanel error={remove.error} />
        </div>
      )}
    </li>
  )
}

/** Where a link on a member row should go. Every type has its own detail path. */
function detailPathFor(targetType: RecordTargetType, targetId: string): string {
  switch (targetType) {
    case 'person':
      return `/people/${targetId}`
    case 'company':
      return `/companies/${targetId}`
    case 'deal':
      return `/deals/${targetId}`
    case 'opportunity':
      return `/opportunities/${targetId}`
    case 'partnership':
      return `/partnerships/${targetId}`
    case 'raise':
      return `/fundraising/${targetId}`
    case 'enquiry':
      return `/enquiries/${targetId}`
    case 'event':
      return `/events/${targetId}`
    case 'candidate':
      // A candidate has no page of its own; the person's does.
      return `/hiring`
    case 'attendance':
      return `/events`
  }
}

/**
 * A "search or pick" combobox that queries the collection matching the list's
 * type. Each type gets its own component so React sees a stable set of hook
 * calls per render.
 */
function MemberPicker({
  targetType,
  attached,
  onPick,
}: {
  readonly targetType: RecordTargetType
  readonly attached: ReadonlySet<string>
  readonly onPick: (id: string) => void
}): React.JSX.Element {
  switch (targetType) {
    case 'person':
      return <PeoplePicker attached={attached} onPick={onPick} />
    case 'company':
      return <CompaniesPicker attached={attached} onPick={onPick} />
    case 'deal':
      return <DealsPicker attached={attached} onPick={onPick} />
    case 'opportunity':
      return <OpportunitiesPicker attached={attached} onPick={onPick} />
    case 'partnership':
      return <PartnershipsPicker attached={attached} onPick={onPick} />
    case 'raise':
      return <RaisesPicker attached={attached} onPick={onPick} />
    case 'enquiry':
      return <EnquiriesPicker attached={attached} onPick={onPick} />
    case 'event':
      return <EventsPicker attached={attached} onPick={onPick} />
    case 'candidate':
      return (
        <p className="text-[12px] text-ink-faint">
          Candidate lists have no inline picker in this release. Add candidacies from a role's
          page, then attach them here through the API.
        </p>
      )
    case 'attendance':
      return (
        <p className="text-[12px] text-ink-faint">
          Attendance lists have no inline picker in this release. Register people on an Event,
          then attach them here through the API.
        </p>
      )
  }
}

interface PickerProps {
  readonly attached: ReadonlySet<string>
  readonly onPick: (id: string) => void
}

function PeoplePicker({ attached, onPick }: PickerProps): React.JSX.Element {
  const [search, setSearch] = useState('')
  const records = usePeople({ term: trimmedOrUndefined(search) })
  const options: readonly SearchOption[] = records.records
    .filter((row) => !attached.has(row.id))
    .map((row) => ({ id: row.id, label: row.name, meta: row.email ?? undefined }))

  return <PickerBox onQueryChange={setSearch} onPick={onPick} options={options} />
}

function CompaniesPicker({ attached, onPick }: PickerProps): React.JSX.Element {
  const [search, setSearch] = useState('')
  const records = useCompanies({ term: trimmedOrUndefined(search) })
  const options: readonly SearchOption[] = records.records
    .filter((row) => !attached.has(row.id))
    .map((row) => ({ id: row.id, label: row.name, meta: row.domain ?? undefined }))

  return <PickerBox onQueryChange={setSearch} onPick={onPick} options={options} />
}

function DealsPicker({ attached, onPick }: PickerProps): React.JSX.Element {
  const [search, setSearch] = useState('')
  const records = useDeals({ term: trimmedOrUndefined(search) })
  const options: readonly SearchOption[] = records.records
    .filter((row) => !attached.has(row.id))
    .map((row) => ({ id: row.id, label: row.name }))

  return <PickerBox onQueryChange={setSearch} onPick={onPick} options={options} />
}

function OpportunitiesPicker({ attached, onPick }: PickerProps): React.JSX.Element {
  const [search, setSearch] = useState('')
  const records = useOpportunities({ term: trimmedOrUndefined(search) })
  const options: readonly SearchOption[] = records.records
    .filter((row) => !attached.has(row.id))
    .map((row) => ({ id: row.id, label: row.name }))

  return <PickerBox onQueryChange={setSearch} onPick={onPick} options={options} />
}

function PartnershipsPicker({ attached, onPick }: PickerProps): React.JSX.Element {
  const [search, setSearch] = useState('')
  const records = usePartnerships({ term: trimmedOrUndefined(search) })
  const options: readonly SearchOption[] = records.records
    .filter((row) => !attached.has(row.id))
    .map((row) => ({ id: row.id, label: row.name }))

  return <PickerBox onQueryChange={setSearch} onPick={onPick} options={options} />
}

function RaisesPicker({ attached, onPick }: PickerProps): React.JSX.Element {
  const [search, setSearch] = useState('')
  const records = useRaises({ term: trimmedOrUndefined(search) })
  const options: readonly SearchOption[] = records.records
    .filter((row) => !attached.has(row.id))
    .map((row) => ({ id: row.id, label: row.name }))

  return <PickerBox onQueryChange={setSearch} onPick={onPick} options={options} />
}

function EnquiriesPicker({ attached, onPick }: PickerProps): React.JSX.Element {
  const [search, setSearch] = useState('')
  const records = useEnquiries({ term: trimmedOrUndefined(search) })
  const options: readonly SearchOption[] = records.records
    .filter((row) => !attached.has(row.id))
    .map((row) => ({ id: row.id, label: row.name }))

  return <PickerBox onQueryChange={setSearch} onPick={onPick} options={options} />
}

function EventsPicker({ attached, onPick }: PickerProps): React.JSX.Element {
  const [search, setSearch] = useState('')
  const records = useEvents({ term: trimmedOrUndefined(search) })
  const options: readonly SearchOption[] = records.records
    .filter((row) => !attached.has(row.id))
    .map((row) => ({ id: row.id, label: row.name }))

  return <PickerBox onQueryChange={setSearch} onPick={onPick} options={options} />
}

function PickerBox({
  onQueryChange,
  onPick,
  options,
}: {
  readonly onQueryChange: (value: string) => void
  readonly onPick: (id: string) => void
  readonly options: readonly SearchOption[]
}): React.JSX.Element {
  return (
    <EntitySearch
      options={options}
      value=""
      onChange={onPick}
      onQueryChange={onQueryChange}
      placeholder="Search…"
      emptyMessage="No matches"
      size="md"
    />
  )
}

function trimmedOrUndefined(value: string): string | undefined {
  const trimmed = value.trim()

  return trimmed.length > 0 ? trimmed : undefined
}
