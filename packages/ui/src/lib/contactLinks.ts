/**
 * `tel:` and `mailto:` and website hrefs for values a record stores as text.
 * Kept in one place so a list cell and a detail field dial the same number.
 */

/** Strips everything a dialer cannot use, keeping a leading `+`. */
export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/gu, '')}`
}

export function mailtoHref(email: string): string {
  return `mailto:${email}`
}

/**
 * A company domain is stored bare (`example.com`), but an import can carry a
 * full URL. Only http and https are linked: any other scheme in the stored
 * value is treated as part of a host and gets `https://` in front, so a
 * `javascript:` value can never become a live link.
 */
export function websiteHref(domain: string): string {
  const trimmed = domain.trim()

  return /^https?:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`
}
