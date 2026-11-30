import type { FormBlockedSender } from '@kelpie/schemas'
import { useState } from 'react'
import { Link } from 'react-router'

import { useTimezone } from '../../api/resources/account.ts'
import {
  useCreateFormBlockedSender,
  useDeleteFormBlockedSender,
  useFormBlockedSenders,
} from '../../api/resources/forms.ts'
import { DataTable } from '../../components/DataTable.tsx'
import type { Column } from '../../components/DataTable.tsx'
import { PageHeader } from '../../components/PageHeader.tsx'
import { Paginator } from '../../components/Paginator.tsx'
import { ErrorPanel, LoadingPanel } from '../../components/QueryState.tsx'
import { formatDateTime } from '../../lib/dates.ts'

/**
 * The workspace's blocked senders: addresses whose submits are held as spam
 * on every form.
 *
 * An address arrives here from "Mark as spam" on a submission, or typed in
 * by hand. Removing one lets that address submit again; what it already sent
 * stays where it is.
 */
export function BlockedSendersPage(): React.JSX.Element {
  const blocked = useFormBlockedSenders()
  const create = useCreateFormBlockedSender()
  const remove = useDeleteFormBlockedSender()
  const timezone = useTimezone()
  const [email, setEmail] = useState('')

  function add(): void {
    const address = email.trim()

    if (address.length === 0) {
      return
    }

    create
      .runAsync({ email: address })
      .then(() => {
        setEmail('')
      })
      .catch(() => undefined)
  }

  const columns: readonly Column<FormBlockedSender>[] = [
    {
      key: 'email',
      header: 'Email address',
      render: (row) => <span className="text-ink">{row.email}</span>,
    },
    {
      key: 'createdAt',
      header: 'Blocked',
      className: 'w-48',
      render: (row) => (
        <span className="font-mono text-[12px] text-ink-muted">
          {formatDateTime(row.createdAt, timezone)}
        </span>
      ),
    },
    {
      key: 'remove',
      header: '',
      className: 'w-24 text-right',
      render: (row) => (
        <button
          type="button"
          disabled={remove.isPending}
          onClick={() => {
            remove.run(row.id)
          }}
          aria-label={`Unblock ${row.email}`}
          className="rounded-md border border-border px-2.5 py-1 text-[12px] font-medium text-ink-muted transition hover:border-danger hover:text-danger disabled:opacity-50"
        >
          Unblock
        </button>
      ),
    },
  ]

  return (
    <div className="animate-fade-in mx-auto max-w-3xl">
      <Link
        to="/forms"
        className="mb-4 inline-flex text-[12px] font-medium text-ink-muted transition hover:text-accent"
      >
        ← Forms
      </Link>
      <PageHeader
        title="Blocked senders"
        description="Kelpie holds every submission from these addresses as spam, on all your forms. The sender still sees the thank-you message."
      />

      <form
        className="mb-4 flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          add()
        }}
      >
        <label className="sr-only" htmlFor="blocked-sender-email">
          Email address to block
        </label>
        <input
          id="blocked-sender-email"
          type="email"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value)
          }}
          placeholder="name@example.com"
          className="w-full max-w-xs rounded-md border border-border bg-transparent px-2.5 py-1.5 text-[13px] outline-none placeholder:text-ink-faint focus:border-accent"
        />
        <button
          type="submit"
          disabled={create.isPending || email.trim().length === 0}
          className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-semibold text-accent-fg transition hover:bg-accent-hover disabled:opacity-50"
        >
          {create.isPending ? 'Blocking…' : 'Block'}
        </button>
      </form>

      {create.error !== null && (
        <div className="mb-3">
          <ErrorPanel error={create.error} />
        </div>
      )}
      {remove.error !== null && (
        <div className="mb-3">
          <ErrorPanel error={remove.error} />
        </div>
      )}

      {blocked.error !== null ? (
        <ErrorPanel error={blocked.error} />
      ) : blocked.isLoading ? (
        <LoadingPanel label="Loading blocked senders…" />
      ) : (
        <>
          <DataTable
            columns={columns}
            rows={blocked.records}
            getRowId={(row) => row.id}
            emptyMessage="No blocked senders"
            emptyDescription="Block an address here, or tick “Block” when you mark a submission as spam."
          />
          <Paginator list={blocked} />
        </>
      )}
    </div>
  )
}
