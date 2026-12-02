import { SOCIAL_NETWORK_LABELS, formatAddress, primaryAddress } from '@kelpie/schemas'
import type { Person } from '@kelpie/schemas'
import { useState } from 'react'
import { useNavigate } from 'react-router'

import { useTimezone } from '../api/resources/account.ts'
import { useCreatePerson, usePeople } from '../api/resources/people.ts'
import { AddRecordPanel } from '../components/AddRecordPanel.tsx'
import type { AddRecordValues } from '../components/AddRecordPanel.tsx'
import { useAiDrawer } from '../components/aiDrawerState.ts'
import { CompanyLinks, EmailLink, PhoneLinks, RecordLink } from '../components/CellLinks.tsx'
import { Chip } from '../components/Chip.tsx'
import { SocialNetworkIcon } from '../components/SocialNetworkIcon.tsx'
import { ColumnPicker } from '../components/ColumnPicker.tsx'
import { DataTable } from '../components/DataTable.tsx'
import { BulkActions } from '../components/BulkActions.tsx'
import { AddFromNotesButton } from '../components/PersonIntakePanel.tsx'
import { personIntakeTask } from '../components/personIntakeTask.tsx'
import type { Column } from '../components/DataTable.tsx'
import { FilterBar, PageHeader } from '../components/PageHeader.tsx'
import { Paginator } from '../components/Paginator.tsx'
import { ErrorPanel, LoadingPanel } from '../components/QueryState.tsx'
import { useBulkSelection } from '../lib/bulkSelection.ts'
import { formatDate } from '../lib/dates.ts'
import { useListView } from '../lib/listView.ts'
import { serverSortOnly } from '../lib/sort.ts'
import { usePeopleDirectory } from './positionDirectory.ts'

/**
 * Column catalog for People. Every field the wire schema carries appears here,
 * plus the two joined-in columns (position title, company names) computed from
 * the position directory. `sortKey` names the server field; `getSortValue`
 * enables the DataTable's page-local sort for columns the server does not
 * index. Everything not in `DEFAULT_VISIBLE_KEYS` starts hidden and comes back
 * through the Columns picker.
 */
const DEFAULT_VISIBLE_KEYS: readonly string[] = ['name', 'email', 'phones', 'company', 'updatedAt']

/** The sort fields `/v1/people` accepts. Anything else is a client-only sort. */
const SERVER_SORT_KEYS: readonly string[] = ['name', 'created_at', 'updated_at']

/** Written out because "Firstname" is what deriving these from the key would give. */
const NAME_PART_HEADERS = {
  salutation: 'Salutation',
  firstName: 'First name',
  lastName: 'Last name',
  suffix: 'Suffix',
} as const

/**
 * The People list.
 *
 * The filter box is the API's `?q=`, not a client-side scan of an array. That is
 * the whole difference from the mockup, and it means the filter matches the
 * position titles and company names the server joins in, which no client-side
 * filter over a page of people could see.
 */
export function PeoplePage(): React.JSX.Element {
  const [term, setTerm] = useState('')
  const [sort, setSort] = useState<string | undefined>(undefined)
  const navigate = useNavigate()
  const timezone = useTimezone()
  const hasFilter = term.trim().length > 0
  const people = usePeople({
    term: hasFilter ? term.trim() : undefined,
    sort: serverSortOnly(sort, SERVER_SORT_KEYS),
  })
  const bulk = useBulkSelection({ filter: hasFilter ? { q: term.trim() } : {}, resetOn: [sort] })
  const directory = usePeopleDirectory(people.records.map((person) => person.id))
  const createPerson = useCreatePerson()
  const aiDrawer = useAiDrawer()

  const [adding, setAdding] = useState(false)

  function addPerson(values: AddRecordValues): void {
    createPerson
      .runAsync({ name: values.name })
      .then((record) => navigate(`/people/${record.id}`))
      // The failure is shown from `createPerson.error` below.
      .catch(() => undefined)
  }

  const columns: readonly Column<Person>[] = [
    {
      key: 'name',
      header: 'Name',
      sortKey: 'name',
      render: (person) => (
        <RecordLink to={`/people/${person.id}`} className="font-medium text-ink">
          {person.name}
        </RecordLink>
      ),
    },
    // Hidden by default, and sorted page-locally rather than by the server: the
    // parts are nullable, and `?sort=` is keyset paged, which cannot seek past a
    // null. The catalog carries them so a workspace that imported them can put
    // them back through the Columns picker.
    ...(['salutation', 'firstName', 'lastName', 'suffix'] as const).map(
      (key): Column<Person> => ({
        key,
        header: NAME_PART_HEADERS[key],
        getSortValue: (person) => person[key],
        render: (person) => person[key] ?? '—',
      }),
    ),
    {
      key: 'position',
      header: 'Position',
      getSortValue: (person) => directory.titleFor(person.id) ?? null,
      render: (person) => directory.titleFor(person.id) ?? '—',
    },
    {
      key: 'company',
      header: 'Company',
      getSortValue: (person) => directory.companyNamesFor(person.id).join(', ') || null,
      render: (person) => <CompanyLinks companies={directory.companiesFor(person.id)} />,
    },
    {
      key: 'email',
      header: 'Email',
      getSortValue: (person) => person.email,
      render: (person) => <EmailLink email={person.email} />,
    },
    {
      key: 'phones',
      header: 'Phones',
      getSortValue: (person) => person.phones.join(', ') || null,
      render: (person) => <PhoneLinks phones={person.phones} />,
    },
    {
      key: 'socials',
      header: 'Socials',
      getSortValue: (person) => person.socialProfiles.map((entry) => entry.network).join(', ') || null,
      render: (person) =>
        person.socialProfiles.length === 0 ? '—' : (
          <span className="flex flex-wrap gap-1">
            {person.socialProfiles.map((entry) => (
              <Chip key={entry.network}>
                <span className="inline-flex items-center gap-1">
                  <SocialNetworkIcon network={entry.network} className="size-3" />
                  <span className="text-[10px]">{SOCIAL_NETWORK_LABELS[entry.network]}</span>
                </span>
              </Chip>
            ))}
          </span>
        ),
    },
    {
      key: 'addresses',
      header: 'Address',
      getSortValue: (person) => {
        const address = primaryAddress(person.addresses)

        return address === undefined ? null : formatAddress(address)
      },
      render: (person) => {
        const address = primaryAddress(person.addresses)

        return address === undefined ? '—' : formatAddress(address)
      },
    },
    {
      key: 'timezone',
      header: 'Timezone',
      getSortValue: (person) => person.timezone,
      render: (person) =>
        person.timezone === null ? '—' : (
          <span className="font-mono text-[12px] text-ink-muted">{person.timezone}</span>
        ),
    },
    {
      key: 'preferredChannel',
      header: 'Preferred channel',
      getSortValue: (person) => person.preferredChannel,
      render: (person) => <span className="capitalize">{person.preferredChannel}</span>,
    },
    {
      key: 'influence',
      header: 'Influence',
      getSortValue: (person) => person.influence,
      render: (person) => <span className="capitalize">{person.influence.replace('_', ' ')}</span>,
    },
    {
      key: 'relationship',
      header: 'Relationship',
      getSortValue: (person) => person.relationship,
      render: (person) => <span className="capitalize">{person.relationship}</span>,
    },
    {
      key: 'summary',
      header: 'Summary',
      getSortValue: (person) => person.summary || null,
      render: (person) =>
        person.summary.length === 0 ? '—' : (
          <span className="text-ink-muted">{person.summary}</span>
        ),
    },
    {
      key: 'tags',
      header: 'Tags',
      // On a phone the tag chips wrap one per line and make every row tall.
      className: 'hidden md:table-cell',
      getSortValue: (person) => person.tags.join(', ') || null,
      render: (person) =>
        person.tags.length > 0 ? (
          <span className="flex flex-wrap gap-1">
            {person.tags.map((tag) => (
              <Chip key={tag}>
                <span className="text-[10px]">{tag}</span>
              </Chip>
            ))}
          </span>
        ) : (
          '—'
        ),
    },
    {
      key: 'lastContactedAt',
      header: 'Last contacted',
      getSortValue: (person) => person.lastContactedAt,
      render: (person) =>
        person.lastContactedAt === null ? '—' : formatDate(person.lastContactedAt, timezone),
    },
    {
      key: 'createdAt',
      header: 'Created',
      sortKey: 'created_at',
      render: (person) => formatDate(person.createdAt, timezone),
    },
    {
      key: 'updatedAt',
      header: 'Updated',
      sortKey: 'updated_at',
      render: (person) => formatDate(person.updatedAt, timezone),
    },
  ]

  const supportedKeys = columns.map((column) => column.key)
  const listView = useListView('people', supportedKeys, DEFAULT_VISIBLE_KEYS)
  const pickerOptions = columns.map((column) => ({ key: column.key, label: column.header }))

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="People"
        onAdd={() => {
          setAdding(true)
        }}
        addLabel="Add person"
        actions={
          <>
            <ColumnPicker
              options={pickerOptions}
              visibleKeys={listView.visibleKeys}
              onChange={listView.setVisibleKeys}
            />
            <AddFromNotesButton
              onClick={() => {
                aiDrawer.open(personIntakeTask())
              }}
            />
          </>
        }
      />
      <BulkActions
        targetType="person"
        selection={bulk}
        pageIds={people.records.map((person) => person.id)}
        hasNextPage={people.hasNext}
        noun={{ one: 'person', many: 'people' }}
      >
        <FilterBar
          value={term}
          onChange={setTerm}
          placeholder="Filter by name, position, company…"
        />
      </BulkActions>

      {adding && (
        <AddRecordPanel
          title="Add person"
          isPending={createPerson.isPending}
          onCancel={() => {
            setAdding(false)
          }}
          onCreate={addPerson}
        />
      )}

      {createPerson.error !== null && (
        <div className="mb-3">
          <ErrorPanel error={createPerson.error} />
        </div>
      )}

      {people.error !== null ? (
        <ErrorPanel error={people.error} />
      ) : people.isLoading ? (
        <LoadingPanel label="Loading people…" />
      ) : (
        <>
          <Paginator list={people} placement="top" />
          <DataTable
            columns={columns}
            rows={people.records}
            getRowId={(person) => person.id}
            onRowClick={(person) => {
              void navigate(`/people/${person.id}`)
            }}
            emptyMessage={hasFilter ? 'No people match this filter' : 'No people yet'}
            emptyDescription={hasFilter ? 'Try a different search term.' : undefined}
            emptyAction={
              hasFilter
                ? undefined
                : {
                    label: 'Add person',
                    onClick: () => {
                      setAdding(true)
                    },
                  }
            }
            sort={sort}
            onSortChange={setSort}
            visibleColumnKeys={listView.visibleKeys}
            selection={{ ...bulk, rowLabel: (person) => person.name }}
          />
          {!directory.isComplete && !directory.isLoading && (
            <p className="mt-2 text-[11px] text-ink-faint">
              These people hold more positions than one page returns, so some rows may read “—”.
            </p>
          )}
          <Paginator list={people} />
        </>
      )}
    </div>
  )
}
