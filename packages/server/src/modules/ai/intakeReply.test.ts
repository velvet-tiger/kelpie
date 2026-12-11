import { personIntakeItemWireSchema } from '@kelpie/schemas'
import { describe, expect, it } from 'vitest'

import { mergePersonUpdate } from './intake.ts'
import {
  keepSources,
  normaliseResearch,
  normaliseUrl,
  renderNote,
  researchFindingsReplySchema,
  researchReplySchema,
} from './intakeReply.ts'

/** The pure rules that turn a person-intake reply into the wire shape. */

describe('normaliseUrl', () => {
  it('adds a scheme to a bare host and refuses what is not a web URL', () => {
    expect(normaliseUrl('linkedin.com/in/dana')).toBe('https://linkedin.com/in/dana')
    expect(normaliseUrl('  https://example.com/a  ')).toBe('https://example.com/a')
    expect(normaliseUrl('mailto:dana@example.com')).toBeUndefined()
    expect(normaliseUrl('javascript:alert(1)')).toBeUndefined()
    expect(normaliseUrl('not a url')).toBeUndefined()
    expect(normaliseUrl('')).toBeUndefined()
  })

  it('never answers a non-http scheme', () => {
    for (const raw of ['javascript:alert(1)', 'ftp://example.com/file', 'data:text/html,hi']) {
      const url = normaliseUrl(raw)
      expect(url === undefined || url.startsWith('https://')).toBe(true)
    }
  })

  /** Percent-encoding makes the URL longer than what was typed; the wire schema reads the longer one. */
  it('drops a URL that is over 2000 characters once encoded', () => {
    const raw = `https://example.com/${'é'.repeat(400)}`

    expect(raw.length).toBeLessThan(2000)
    expect(normaliseUrl(raw)).toBeUndefined()
    expect(normaliseUrl(`https://example.com/${'é'.repeat(100)}`)).toMatch(/^https:\/\/example\.com\//u)
  })
})

describe('normaliseUrl', () => {
  it('drops a URL with another scheme, and does not read the scheme as a host', () => {
    for (const raw of [
      'file:///etc/passwd',
      'ftp://example.com/file',
      'javascript://example.com/%0Aalert(1)',
      'javascript:1',
      'tel:555',
      'intent://example.com/#Intent;scheme=http;end',
    ]) {
      expect(normaliseUrl(raw), raw).toBeUndefined()
    }
  })

  it('keeps a host with no dot when the URL names http or https itself', () => {
    expect(normaliseUrl('http://localhost:3000/team')).toBe('http://localhost:3000/team')
    expect(normaliseUrl('https://intranet/people/dana')).toBe('https://intranet/people/dana')
  })

  it('keeps a bare host with a port', () => {
    expect(normaliseUrl('example.com:8443/in/dana')).toBe('https://example.com:8443/in/dana')
  })
})

describe('keepSources', () => {
  it('keeps a cited URL only when the search returned it, matching loosely', () => {
    const kept = keepSources(
      [
        { url: 'https://brightline.health/team', title: '' },
        { url: 'https://invented.example/page', title: 'Invented' },
        { url: 'brightline.health/team/', title: 'Duplicate' },
      ],
      [{ url: 'https://www.brightline.health/team/', title: 'Brightline team' }],
      '',
    )

    // The URL kept is the search's own, not the model's spelling of it.
    expect(kept).toEqual([{ url: 'https://www.brightline.health/team/', title: 'Brightline team' }])
  })

  it('never keeps a fragment, a port or a scheme the model added to a searched URL', () => {
    const searched = [{ url: 'https://allowed.example/page', title: 'Page' }]

    expect(keepSources([{ url: 'https://allowed.example/page#secret-crm-data', title: '' }], searched, '')).toEqual([
      { url: 'https://allowed.example/page', title: 'Page' },
    ])
    expect(keepSources([{ url: 'http://allowed.example/page', title: '' }], searched, '')).toEqual([
      { url: 'https://allowed.example/page', title: 'Page' },
    ])
    expect(keepSources([{ url: 'https://allowed.example:8443/page', title: '' }], searched, '')).toEqual([])
    expect(keepSources([{ url: 'https://allowed.example/page?q=secret', title: '' }], searched, '')).toEqual([])
  })

  it('keeps a pasted URL as the notes have it, and only on the same host and port', () => {
    const notes = 'Profile: https://allowed.example/page. Staging is at allowed.example:8443/admin, mail dana@mail.example'

    expect(keepSources([{ url: 'https://allowed.example/page#secret-crm-data', title: 'Page' }], undefined, notes)).toEqual([
      { url: 'https://allowed.example/page', title: 'Page' },
    ])
    expect(keepSources([{ url: 'https://allowed.example:8443/admin', title: 'Admin' }], undefined, notes)).toEqual([
      { url: 'https://allowed.example:8443/admin', title: 'Admin' },
    ])
    for (const url of [
      'https://allowed.example:9000/page',
      'https://allowed.example/admin',
      // Part of a pasted URL is not that URL.
      'https://lowed.example/page',
      'https://allowed.example/pa',
      // An email address names a mailbox, not a page.
      'https://mail.example/',
    ]) {
      expect(keepSources([{ url, title: 'No' }], undefined, notes)).toEqual([])
    }
  })

  it('uses the pasted notes as the allow-list when there was no search', () => {
    const kept = keepSources(
      [
        { url: 'https://brightline.health/team', title: 'Team' },
        { url: 'https://elsewhere.example/', title: 'Elsewhere' },
      ],
      undefined,
      'See https://brightline.health/team for more',
    )

    expect(kept).toEqual([{ url: 'https://brightline.health/team', title: 'Team' }])
  })
})

describe('keepSources, reading URLs out of the notes', () => {
  const keptFrom = (notes: string, url: string): string[] =>
    keepSources([{ url, title: 'T' }], undefined, notes).map((source) => source.url)

  it('never allow-lists a host the user did not write', () => {
    for (const [notes, url] of [
      // The local part of an email address, and its domain.
      ['dana.reyes@brightline.health', 'https://dana.reyes/'],
      ['dana.reyes@brightline.health', 'https://brightline.health/'],
      // Credentials before the real host.
      ['https://allowed.example@evil.example/x', 'https://allowed.example/'],
      ['https://allowed.example@evil.example/x', 'https://evil.example/x'],
      // The ASCII tail of a host in another alphabet.
      ['https://m\u00FCnchen.example/team', 'https://nchen.example/team'],
      ['m\u00FCnchen.example/team', 'https://nchen.example/team'],
      // Dotted words that are not web addresses.
      ['Use a title, e.g. CTO', 'https://e.g/'],
      ['Upgrade to v1.2 soon', 'https://v1.2/'],
      ['Release 1.2.3 shipped', 'https://1.2.3/'],
      ['See file.txt for more', 'https://file.txt/'],
      ['See brightline.health for more', 'https://brightline.health/'],
      // A host that goes on is another host.
      ['www.allowed.example.evil.test', 'https://www.allowed.example/'],
      ['www.allowed.example@evil.test', 'https://www.allowed.example/'],
    ] as const) {
      expect(keptFrom(notes, url), `${notes} must not allow ${url}`).toEqual([])
    }
  })

  it('keeps a pasted URL through markdown, Slack and bracket punctuation', () => {
    for (const notes of [
      '[https://x.com/a](https://x.com/a)',
      '[her profile](https://x.com/a)',
      '**https://x.com/a**',
      '_https://x.com/a_',
      '<https://x.com/a|label>',
      '(see https://x.com/a).',
      'x.com/a, and more',
      'www.x.com/a',
    ]) {
      expect(keptFrom(notes, 'https://x.com/a'), notes).toHaveLength(1)
    }

    const wikipedia = 'https://en.wikipedia.org/wiki/Dana_(engineer)'
    expect(keptFrom(wikipedia, wikipedia)).toEqual([wikipedia])
    expect(keptFrom(`(her page: ${wikipedia})`, wikipedia)).toEqual([wikipedia])
    expect(keptFrom('https://m\u00FCnchen.example/team', 'https://m\u00FCnchen.example/team')).toEqual([
      'https://xn--mnchen-3ya.example/team',
    ])
    expect(keptFrom('Site: www.x.com.', 'https://www.x.com/')).toEqual(['https://www.x.com/'])
  })
})

describe('researchFindingsReplySchema', () => {
  it('requires the findings key, and allows it to be empty', () => {
    expect(researchFindingsReplySchema.safeParse({}).success).toBe(false)
    expect(researchFindingsReplySchema.safeParse({ sources: [] }).success).toBe(false)
    expect(researchFindingsReplySchema.parse({ findings: '  ' })).toEqual({ findings: '', sources: [] })
  })

  it('cuts long findings to the limit instead of refusing them', () => {
    const parsed = researchFindingsReplySchema.parse({ findings: 'a'.repeat(20_000) })

    expect(parsed.findings).toHaveLength(16_000)
  })
})

describe('renderNote', () => {
  it('appends the sources, and strips brackets that would break the link', () => {
    expect(renderNote('Found things.', [{ url: 'https://a.example/', title: 'A [draft]' }])).toBe(
      'Found things.\n\n**Sources**\n- [A draft](https://a.example/)',
    )
    expect(renderNote('  ', [])).toBeNull()
  })
})

describe('normaliseResearch', () => {
  const base = {
    person: { name: 'Dana Reyes' },
    companies: [
      { ref: 'person', name: 'Brightline', existing_id: 'com_1' },
      { ref: 'b', name: 'Other', existing_id: 'com_2' },
    ],
    positions: [
      { company_ref: 'person', title: 'CTO' },
      { company_ref: 'person', title: 'cto' },
      { company_ref: 'b', title: 'Advisor' },
    ],
    enquiries: [{ company_ref: 'unknown', name: 'Inbound', reason: 'Asked' }],
  }

  it('keys every item, keeps offered ids only, drops duplicates and positions already held', () => {
    const items = normaliseResearch({
      reply: researchReplySchema.parse(base),
      existingPersonId: 'per_1',
      offeredCompanyIds: new Set(['com_1']),
      heldPositions: new Set(),
      sources: [],
    })

    expect(items.map((item) => item.key)).toEqual(['person', 'co1', 'co2', 'pos1', 'pos2', 'en1'])
    expect(items[0]).toMatchObject({ action: 'update', existing_id: 'per_1' })
    // A model ref of "person" still maps to a company key, not the Person's.
    expect(items[1]).toMatchObject({ key: 'co1', action: 'existing', existing_id: 'com_1' })
    expect(items[2]).toMatchObject({ key: 'co2', action: 'create', existing_id: null })
    // An enquiry with an unknown company keeps going without one.
    expect(items[5]).toMatchObject({ kind: 'enquiry', company_key: null })

    for (const item of items) {
      expect(personIntakeItemWireSchema.safeParse(item).success).toBe(true)
    }
  })

  it('does not propose a position the existing person holds', () => {
    const items = normaliseResearch({
      reply: researchReplySchema.parse(base),
      existingPersonId: 'per_1',
      offeredCompanyIds: new Set(['com_1']),
      heldPositions: new Set(['com_1:cto']),
      sources: [],
    })

    expect(items.filter((item) => item.kind === 'position')).toEqual([
      { key: 'pos1', kind: 'position', company_key: 'co2', title: 'Advisor' },
    ])
  })

  it('drops a bad enum or social network rather than failing the reply', () => {
    const reply = researchReplySchema.parse({
      person: {
        name: 'Dana',
        influence: 'kingmaker',
        social_profiles: [
          { network: 'LinkedIn', url: 'linkedin.com/in/dana' },
          { network: 'friendster', url: 'https://friendster.example/dana' },
        ],
      },
      companies: [{ ref: 'a', name: 'Co', size_band: 'huge' }],
    })
    const [person, company] = normaliseResearch({
      reply,
      existingPersonId: null,
      offeredCompanyIds: new Set(),
      heldPositions: new Set(),
      sources: [],
    })

    expect(person).toMatchObject({
      fields: { name: 'Dana', social_profiles: [{ network: 'linkedin', url: 'https://linkedin.com/in/dana' }] },
    })
    expect(person?.kind === 'person' ? person.fields.influence : 'wrong kind').toBeUndefined()
    expect(company?.kind === 'company' ? company.fields.size_band : 'wrong kind').toBeUndefined()
  })
})

describe('mergePersonUpdate', () => {
  it('fills blanks, unions lists, and leaves the name and filled fields alone', () => {
    const update = mergePersonUpdate(
      {
        name: 'Dana R.',
        email: null,
        summary: 'Keep',
        timezone: '',
        tags: ['Investor'],
        phones: [],
        social_profiles: [{ network: 'linkedin', url: 'https://linkedin.com/in/old' }],
      },
      {
        name: 'Dana Reyes',
        email: 'dana@example.com',
        summary: 'Replace',
        timezone: 'America/Chicago',
        tags: ['investor', 'hlth'],
        social_profiles: [
          { network: 'linkedin', url: 'https://linkedin.com/in/new' },
          { network: 'github', url: 'https://github.com/dana' },
        ],
      },
    )

    expect(update).toEqual({
      email: 'dana@example.com',
      timezone: 'America/Chicago',
      tags: ['Investor', 'hlth'],
      social_profiles: [
        { network: 'linkedin', url: 'https://linkedin.com/in/old' },
        { network: 'github', url: 'https://github.com/dana' },
      ],
    })
  })

  it('answers nothing when there is nothing new', () => {
    expect(mergePersonUpdate({ name: 'Dana', tags: ['a'] }, { name: 'Dana', tags: ['A'] })).toEqual({})
  })
})
