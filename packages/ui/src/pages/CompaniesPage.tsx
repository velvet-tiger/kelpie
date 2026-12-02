import { formatAddress, primaryAddress } from '@kelpie/schemas'
import type { Company, IcpFit } from '@kelpie/schemas'
import { useState } from 'react'
import { useNavigate } from 'react-router'

import { useTimezone } from '../api/resources/account.ts'
import { useCompanies, useCreateCompany } from '../api/resources/companies.ts'
import { RecordLink, WebsiteLink } from '../components/CellLinks.tsx'
import { AddRecordPanel } from '../components/AddRecordPanel.tsx'
import type { AddRecordValues } from '../components/AddRecordPanel.tsx'
import { BulkActions } from '../components/BulkActions.tsx'
import { Chip } from '../components/Chip.tsx'
import type { ChipTone } from '../components/Chip.tsx'
import { ColumnPicker } from '../components/ColumnPicker.tsx'
import { DataTable } from '../components/DataTable.tsx'
import type { Column } from '../components/DataTable.tsx'
import { FilterBar, PageHeader } from '../components/PageHeader.tsx'
import { Paginator } from '../components/Paginator.tsx'
import { ErrorPanel, LoadingPanel } from '../components/QueryState.tsx'
import { useBulkSelection } from '../lib/bulkSelection.ts'
import { formatDate } from '../lib/dates.ts'
import { useListView } from '../lib/listView.ts'
import { serverSortOnly } from '../lib/sort.ts'
import { useCompanyHeadcounts } from './positionDirectory.ts'

/**
 * The Companies list.
 *
 * The mockup's Deals column is absent: Deals have tables and a module but no
 * routes, so there is nothing to count. It returns with that endpoint rather
 * than as a zero that means "not built".
 */

const ICP_TONES: Readonly<Record<IcpFit, ChipTone>> = {
  high: 'success',
  medium: 'warning',
  low: 'danger',
  unknown: 'neutral',
}

const DEFAULT_VISIBLE_KEYS: readonly string[] = ['name', 'domain', 'type', 'updatedAt']

const SERVER_SORT_KEYS: readonly string[] = ['name', 'created_at', 'updated_at']

export function CompaniesPage(): React.JSX.Element {
  const [term, setTerm] = useState('')
  const [sort, setSort] = useState<string | undefined>(undefined)
  const navigate = useNavigate()
  const timezone = useTimezone()
  const hasFilter = term.trim().length > 0
  const companies = useCompanies({
    term: hasFilter ? term.trim() : undefined,
    sort: serverSortOnly(sort, SERVER_SORT_KEYS),
  })
  const bulk = useBulkSelection({ filter: hasFilter ? { q: term.trim() } : {}, resetOn: [sort] })
  const headcounts = useCompanyHeadcounts(companies.records.map((company) => company.id))
  const createCompany = useCreateCompany()

  const [adding, setAdding] = useState(false)

  function addCompany(values: AddRecordValues): void {
    createCompany
      .runAsync({ name: values.name })
      .then((record) => navigate(`/companies/${record.id}`))
      // The failure is shown from `createCompany.error` below.
      .catch(() => undefined)
  }

  const columns: readonly Column<Company>[] = [
    {
      key: 'name',
      header: 'Name',
      sortKey: 'name',
      render: (company) => (
        <RecordLink to={`/companies/${company.id}`} className="font-medium">
          {company.name}
        </RecordLink>
      ),
    },
    {
      key: 'domain',
      header: 'Domain',
      getSortValue: (company) => company.domain,
      render: (company) => <WebsiteLink domain={company.domain} />,
    },
    {
      key: 'industry',
      header: 'Industry',
      getSortValue: (company) => company.industry,
      render: (company) => company.industry ?? '—',
    },
    {
      key: 'addresses',
      header: 'Address',
      getSortValue: (company) => {
        const address = primaryAddress(company.addresses)

        return address === undefined ? null : formatAddress(address)
      },
      render: (company) => {
        const address = primaryAddress(company.addresses)

        return address === undefined ? '—' : formatAddress(address)
      },
    },
    {
      key: 'type',
      header: 'Type',
      getSortValue: (company) => company.accountType,
      render: (company) => <span className="capitalize">{company.accountType}</span>,
    },
    {
      key: 'stage',
      header: 'Stage',
      getSortValue: (company) => company.stage,
      render: (company) => <span className="capitalize">{company.stage}</span>,
    },
    {
      key: 'sizeBand',
      header: 'Size',
      getSortValue: (company) => company.sizeBand,
      render: (company) => company.sizeBand ?? '—',
    },
    {
      key: 'icp',
      header: 'ICP fit',
      getSortValue: (company) => company.icpFit,
      render: (company) => <Chip tone={ICP_TONES[company.icpFit]}>{company.icpFit}</Chip>,
    },
    {
      key: 'techStack',
      header: 'Tech stack',
      getSortValue: (company) => company.techStack.join(', ') || null,
      render: (company) =>
        company.techStack.length === 0 ? '—' : (
          <span className="flex flex-wrap gap-1">
            {company.techStack.map((entry) => (
              <Chip key={entry}>
                <span className="text-[10px]">{entry}</span>
              </Chip>
            ))}
          </span>
        ),
    },
    {
      key: 'description',
      header: 'Description',
      getSortValue: (company) => company.description || null,
      render: (company) =>
        company.description.length === 0 ? '—' : (
          <span className="text-ink-muted">{company.description}</span>
        ),
    },
    {
      key: 'summary',
      header: 'Summary',
      getSortValue: (company) => company.summary || null,
      render: (company) =>
        company.summary.length === 0 ? '—' : (
          <span className="text-ink-muted">{company.summary}</span>
        ),
    },
    {
      key: 'tags',
      header: 'Tags',
      getSortValue: (company) => company.tags.join(', ') || null,
      render: (company) =>
        company.tags.length === 0 ? '—' : (
          <span className="flex flex-wrap gap-1">
            {company.tags.map((tag) => (
              <Chip key={tag}>
                <span className="text-[10px]">{tag}</span>
              </Chip>
            ))}
          </span>
        ),
    },
    {
      key: 'people',
      header: 'People',
      className: 'w-20',
      getSortValue: (company) => headcounts.countFor(company.id),
      render: (company) => (
        <span className="font-mono text-[12px]">{headcounts.countFor(company.id)}</span>
      ),
    },
    {
      key: 'createdAt',
      header: 'Created',
      sortKey: 'created_at',
      render: (company) => formatDate(company.createdAt, timezone),
    },
    {
      key: 'updatedAt',
      header: 'Updated',
      sortKey: 'updated_at',
      render: (company) => formatDate(company.updatedAt, timezone),
    },
  ]

  const supportedKeys = columns.map((column) => column.key)
  const listView = useListView('companies', supportedKeys, DEFAULT_VISIBLE_KEYS)
  const pickerOptions = columns.map((column) => ({ key: column.key, label: column.header }))

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Companies"
        onAdd={() => {
          setAdding(true)
        }}
        addLabel="Add company"
        actions={
          <ColumnPicker
            options={pickerOptions}
            visibleKeys={listView.visibleKeys}
            onChange={listView.setVisibleKeys}
          />
        }
      />
      <BulkActions
        targetType="company"
        selection={bulk}
        pageIds={companies.records.map((company) => company.id)}
        hasNextPage={companies.hasNext}
        noun={{ one: 'company', many: 'companies' }}
      >
        <FilterBar value={term} onChange={setTerm} placeholder="Filter by name, type, tags…" />
      </BulkActions>

      {adding && (
        <AddRecordPanel
          title="Add company"
          isPending={createCompany.isPending}
          onCancel={() => {
            setAdding(false)
          }}
          onCreate={addCompany}
        />
      )}

      {createCompany.error !== null && (
        <div className="mb-3">
          <ErrorPanel error={createCompany.error} />
        </div>
      )}

      {companies.error !== null ? (
        <ErrorPanel error={companies.error} />
      ) : companies.isLoading ? (
        <LoadingPanel label="Loading companies…" />
      ) : (
        <>
          <Paginator list={companies} placement="top" />
          <DataTable
            columns={columns}
            rows={companies.records}
            getRowId={(company) => company.id}
            onRowClick={(company) => {
              void navigate(`/companies/${company.id}`)
            }}
            emptyMessage={hasFilter ? 'No companies match this filter' : 'No companies yet'}
            emptyDescription={hasFilter ? 'Try a different search term.' : undefined}
            emptyAction={
              hasFilter
                ? undefined
                : {
                    label: 'Add company',
                    onClick: () => {
                      setAdding(true)
                    },
                  }
            }
            sort={sort}
            onSortChange={setSort}
            visibleColumnKeys={listView.visibleKeys}
            selection={{ ...bulk, rowLabel: (company) => company.name }}
          />
          {!headcounts.isComplete && !headcounts.isLoading && (
            <p className="mt-2 text-[11px] text-ink-faint">
              These companies hold more positions than one page returns, so the counts below are
              a floor rather than a total.
            </p>
          )}
          <Paginator list={companies} />
        </>
      )}
    </div>
  )
}
