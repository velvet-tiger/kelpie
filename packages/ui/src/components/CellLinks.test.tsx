import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { websiteHref } from '../lib/contactLinks.ts'
import { CompanyLink, CompanyLinks, EmailLink, PhoneLinks, RecordLink, WebsiteLink } from './CellLinks.tsx'
import { DataTable } from './DataTable.tsx'
import type { Column } from './DataTable.tsx'

afterEach(cleanup)

interface Row {
  readonly id: string
  readonly name: string
  readonly email: string | null
  readonly phones: readonly string[]
  readonly companies: readonly { readonly id: string; readonly name: string }[]
  readonly domain: string | null
}

const ROW: Row = {
  id: 'p1',
  name: 'Melissa Sanders',
  email: 'melissa@example.com',
  phones: ['(631) 296-9962', '+61 2 9999 0000'],
  companies: [
    { id: 'c1', name: 'New York Savings' },
    { id: 'c2', name: 'Mapledrift' },
  ],
  domain: 'example.com',
}

const COLUMNS: readonly Column<Row>[] = [
  {
    key: 'name',
    header: 'Name',
    render: (row) => <RecordLink to={`/people/${row.id}`}>{row.name}</RecordLink>,
  },
  { key: 'company', header: 'Company', render: (row) => <CompanyLinks companies={row.companies} /> },
  { key: 'email', header: 'Email', render: (row) => <EmailLink email={row.email} /> },
  { key: 'phones', header: 'Phones', render: (row) => <PhoneLinks phones={row.phones} /> },
  { key: 'domain', header: 'Domain', render: (row) => <WebsiteLink domain={row.domain} /> },
  { key: 'plain', header: 'Plain', render: () => 'plain cell' },
]

function renderTable(row: Row, onRowClick: (row: Row) => void): void {
  render(
    <MemoryRouter>
      <DataTable columns={COLUMNS} rows={[row]} getRowId={(r) => r.id} onRowClick={onRowClick} />
    </MemoryRouter>,
  )
}

function hrefOf(name: string): string | null {
  return screen.getByRole('link', { name }).getAttribute('href')
}

describe('list cell links', () => {
  it('links each value to its own target', () => {
    renderTable(ROW, vi.fn())

    expect(hrefOf('Melissa Sanders')).toBe('/people/p1')
    expect(hrefOf('New York Savings')).toBe('/companies/c1')
    expect(hrefOf('Mapledrift')).toBe('/companies/c2')
    expect(hrefOf('melissa@example.com')).toBe('mailto:melissa@example.com')
    expect(hrefOf('(631) 296-9962')).toBe('tel:6312969962')
    expect(hrefOf('+61 2 9999 0000')).toBe('tel:+61299990000')
    expect(hrefOf('example.com')).toBe('https://example.com')
  })

  it('opens the website in a new tab without handing it the opener', () => {
    renderTable(ROW, vi.fn())

    const link = screen.getByRole('link', { name: 'example.com' })

    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('does not fire the row click when a link in a cell is clicked', () => {
    const onRowClick = vi.fn()

    renderTable(ROW, onRowClick)

    for (const name of ['Melissa Sanders', 'New York Savings', 'melissa@example.com', '(631) 296-9962', 'example.com']) {
      fireEvent.click(screen.getByRole('link', { name }))
    }

    expect(onRowClick).not.toHaveBeenCalled()
  })

  it('still fires the row click from a cell with no link', () => {
    const onRowClick = vi.fn()

    renderTable(ROW, onRowClick)
    fireEvent.click(screen.getByText('plain cell'))

    expect(onRowClick).toHaveBeenCalledWith(ROW)
  })

  it('shows a dash and no link for empty values', () => {
    renderTable({ ...ROW, email: null, phones: [], companies: [], domain: null }, vi.fn())

    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual(['Melissa Sanders'])
  })

  it('shows a dash for a company with no id or no loaded name', () => {
    render(
      <MemoryRouter>
        <CompanyLink id={null} name="Ghost" />
        <CompanyLink id="c9" name={undefined} />
      </MemoryRouter>,
    )

    expect(screen.queryAllByRole('link')).toEqual([])
  })
})

describe('websiteHref', () => {
  it('keeps an http or https URL as stored', () => {
    expect(websiteHref('https://example.com/about')).toBe('https://example.com/about')
    expect(websiteHref('HTTP://example.com')).toBe('HTTP://example.com')
  })

  it('never produces a link with a script scheme', () => {
    expect(websiteHref('javascript:alert(1)')).toBe('https://javascript:alert(1)')
  })
})
