import type { MouseEvent, ReactNode } from 'react'
import { Link } from 'react-router'

import { mailtoHref, telHref, websiteHref } from '../lib/contactLinks.ts'

/**
 * Links for list cells.
 *
 * A `DataTable` row opens its record when clicked anywhere. A link inside a
 * cell goes somewhere else (a company, a mail client, a dialer), so each of
 * these stops the click before the row sees it. Without that, clicking an
 * email would open the mail client and also navigate away from the list.
 */
function stopRowClick(event: MouseEvent<HTMLAnchorElement>): void {
  event.stopPropagation()
}

const LINK_CLASS = 'hover:text-accent hover:underline'

/**
 * The row's main label, as a real link to the row's own record. The row click
 * already goes there, but a real link also gives middle-click, "open in new
 * tab" and keyboard focus.
 */
export function RecordLink({
  to,
  children,
  className,
}: {
  readonly to: string
  readonly children: ReactNode
  readonly className?: string | undefined
}): React.JSX.Element {
  return (
    <Link to={to} onClick={stopRowClick} className={`${className ?? ''} ${LINK_CLASS}`}>
      {children}
    </Link>
  )
}

/** Companies, comma separated, each linking to its own page. */
export function CompanyLinks({
  companies,
}: {
  readonly companies: readonly { readonly id: string; readonly name: string }[]
}): React.JSX.Element | string {
  if (companies.length === 0) {
    return '—'
  }

  return (
    <span>
      {companies.map((company, index) => (
        <span key={company.id}>
          {index > 0 && ', '}
          <RecordLink to={`/companies/${company.id}`}>{company.name}</RecordLink>
        </span>
      ))}
    </span>
  )
}

/**
 * One optional company. A name that has not loaded, or a company outside the
 * loaded page, shows a dash rather than a link with no label.
 */
export function CompanyLink({
  id,
  name,
}: {
  readonly id: string | null
  readonly name: string | undefined
}): React.JSX.Element | string {
  return id === null || name === undefined ? '—' : <CompanyLinks companies={[{ id, name }]} />
}

export function EmailLink({ email }: { readonly email: string | null }): React.JSX.Element | string {
  if (email === null) {
    return '—'
  }

  return (
    <a
      href={mailtoHref(email)}
      onClick={stopRowClick}
      className={`font-mono text-[12px] text-ink-muted ${LINK_CLASS}`}
    >
      {email}
    </a>
  )
}

/** One `tel:` link per number, so each dials on its own. */
export function PhoneLinks({
  phones,
}: {
  readonly phones: readonly string[]
}): React.JSX.Element | string {
  if (phones.length === 0) {
    return '—'
  }

  return (
    <span className="font-mono text-[12px] text-ink-muted">
      {phones.map((phone, index) => (
        <span key={`${phone}-${String(index)}`}>
          {index > 0 && ', '}
          <a href={telHref(phone)} onClick={stopRowClick} className={LINK_CLASS}>
            {phone}
          </a>
        </span>
      ))}
    </span>
  )
}

/** A company's website, in a new tab so the list stays where it was. */
export function WebsiteLink({
  domain,
}: {
  readonly domain: string | null
}): React.JSX.Element {
  if (domain === null) {
    return <span className="font-mono text-[12px] text-ink-muted">—</span>
  }

  return (
    <a
      href={websiteHref(domain)}
      target="_blank"
      rel="noopener noreferrer"
      onClick={stopRowClick}
      className={`font-mono text-[12px] text-ink-muted ${LINK_CLASS}`}
    >
      {domain}
    </a>
  )
}
