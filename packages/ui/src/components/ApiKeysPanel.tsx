import type {
  ApiKey,
  ApiKeyGranularScope,
  ApiKeyKind,
  ApiKeyScope,
  ApiKeyScopeGroup,
  ApiKeyScopeResourceRow,
  CreatedApiKey,
} from '@kelpie/schemas'
import {
  API_KEY_DEFAULT_SCOPES,
  API_KEY_OPT_IN_SCOPES,
  API_KEY_PRESET_SCOPES,
  API_KEY_SCOPE_GROUPS,
  API_KEY_SCOPE_LABELS,
  apiKeyScopeRisk,
  expandApiKeyScopes,
  isApiKeyPresetScope,
  isSensitiveApiKeyScope,
  sensitiveApiKeyScopesHeld,
} from '@kelpie/schemas'
import { useId, useMemo, useState } from 'react'
import type { FormEvent } from 'react'

import { useTimezone } from '../api/resources/account.ts'
import { useApiKeys, useCreateApiKey, useRevokeApiKey } from '../api/resources/apiKeys.ts'
import { formatDate } from '../lib/dates.ts'
import { mcpClientConfig, mcpEndpoint } from '../lib/mcpConfig.ts'
import { Chip } from './Chip.tsx'
import { CopyButton } from './CopyButton.tsx'
import { ErrorPanel, LoadingPanel } from './QueryState.tsx'

/**
 * The create/list/revoke flow shared by workspace keys (`/admin/api-keys`) and
 * personal keys (`/account/api-keys`).
 */

export interface ApiKeysPanelProps {
  readonly kind: ApiKeyKind
  readonly namePlaceholder: string
  readonly createTitle: string
  readonly emptyMessage: string
}

const OPT_IN_SCOPES: readonly ApiKeyScope[] = API_KEY_OPT_IN_SCOPES

/**
 * The presets with a tick box in the Presets list. `write:all` is not offered
 * as a preset, and a preset that is an extra permission has its tick box in
 * that section, where it is beside what it risks.
 */
const PRESET_OPTIONS = API_KEY_PRESET_SCOPES.filter((scope) => scope !== 'write:all' && !OPT_IN_SCOPES.includes(scope))

/** The scopes a resource row offers, in read, write, delete order. */
function rowScopes(row: ApiKeyScopeResourceRow): ApiKeyGranularScope[] {
  return [row.read, row.write, row.delete].filter((scope): scope is ApiKeyGranularScope => scope !== undefined)
}

const GRID_SCOPES: ReadonlySet<ApiKeyScope> = new Set(
  API_KEY_SCOPE_GROUPS.flatMap((group) => group.resources.flatMap(rowScopes)),
)

/**
 * The extra permissions that the custom grid has no tick box for, by name or
 * by the scopes they expand to. With custom scopes these are the only extras
 * shown: a second tick box for a scope in the grid could disagree with it.
 */
const EXTRAS_OUTSIDE_GRID = API_KEY_OPT_IN_SCOPES.filter((scope) =>
  [...expandApiKeyScopes([scope])].some((granular) => !GRID_SCOPES.has(granular)),
)

export function ApiKeysPanel({
  kind,
  namePlaceholder,
  createTitle,
  emptyMessage,
}: ApiKeysPanelProps): React.JSX.Element {
  const { records, isLoading, error } = useApiKeys(kind)
  const revokeApiKey = useRevokeApiKey()
  const [showModal, setShowModal] = useState(false)
  const [minted, setMinted] = useState<CreatedApiKey | null>(null)

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => {
            setShowModal(true)
          }}
          className="shrink-0 rounded-md bg-accent px-3.5 py-2 text-[12px] font-semibold text-accent-fg transition hover:bg-accent-hover"
        >
          Create key
        </button>
      </div>

      {minted !== null && (
        <SecretOnce
          apiKey={minted}
          onDismiss={() => {
            setMinted(null)
          }}
        />
      )}

      {error !== null && <ErrorPanel error={error} />}

      {isLoading ? (
        <LoadingPanel label="Loading API keys…" />
      ) : (
        <ApiKeyTable
          keys={records}
          emptyMessage={emptyMessage}
          onRevoke={(id) => {
            revokeApiKey.run(id)
          }}
          isRevoking={revokeApiKey.isPending}
        />
      )}

      {revokeApiKey.error !== null && <ErrorPanel error={revokeApiKey.error} />}

      {showModal && (
        <CreateKeyModal
          kind={kind}
          title={createTitle}
          namePlaceholder={namePlaceholder}
          onCreated={(key) => {
            setShowModal(false)
            setMinted(key)
          }}
          onCancel={() => {
            setShowModal(false)
          }}
        />
      )}
    </div>
  )
}

type AccessMode = 'full' | 'presets' | 'custom'

function CreateKeyModal({
  kind,
  title,
  namePlaceholder,
  onCreated,
  onCancel,
}: {
  readonly kind: ApiKeyKind
  readonly title: string
  readonly namePlaceholder: string
  readonly onCreated: (key: CreatedApiKey) => void
  readonly onCancel: () => void
}): React.JSX.Element {
  const createApiKey = useCreateApiKey()
  const [name, setName] = useState('')
  // The form opens on the scopes the server gives a key that names none, so
  // what a person sees ticked is what a person who only clicks Create gets.
  const [accessMode, setAccessMode] = useState<AccessMode>('presets')
  const [selectedPresets, setSelectedPresets] = useState<readonly ApiKeyScope[]>(API_KEY_DEFAULT_SCOPES)
  const [selectedCustom, setSelectedCustom] = useState<readonly ApiKeyScope[]>([])
  // Apart from the presets and the custom grid: no preset in the list above
  // them includes one, so a person adds it to either.
  const [selectedExtras, setSelectedExtras] = useState<readonly ApiKeyScope[]>([])
  const [showCustom, setShowCustom] = useState(false)
  const hintId = useId()
  const offeredExtras = accessMode === 'custom' ? EXTRAS_OUTSIDE_GRID : API_KEY_OPT_IN_SCOPES

  const presetExpandedScopes = useMemo(
    () => expandApiKeyScopes([...selectedPresets, ...selectedExtras]),
    [selectedPresets, selectedExtras],
  )

  /**
   * Moves to the custom grid. Every extra that the grid can show goes into
   * it, so nothing stays ticked in a place the person can no longer see.
   */
  function enterCustomMode(scopes: readonly ApiKeyScope[]): void {
    const outsideGrid: readonly ApiKeyScope[] = EXTRAS_OUTSIDE_GRID

    setAccessMode('custom')
    setSelectedPresets([])
    setSelectedCustom(scopes.filter((scope) => GRID_SCOPES.has(scope)))
    setSelectedExtras((current) => current.filter((scope) => outsideGrid.includes(scope)))
  }

  // The grid stays open while it holds a tick. What the form sends must be on
  // the page: a hidden grid with ticks in it would send scopes nobody can see.
  const showScopeGrid =
    (accessMode === 'custom' && (showCustom || selectedCustom.length > 0)) ||
    (accessMode === 'presets' && selectedPresets.length > 0)

  const chosenScopes: readonly ApiKeyScope[] =
    accessMode === 'full'
      ? []
      : [...(accessMode === 'presets' ? selectedPresets : selectedCustom), ...selectedExtras]
  // A request with no scopes gets the server's default ones. The form never
  // sends that: it would create a key that differs from what is ticked.
  const nothingChosen = accessMode !== 'full' && chosenScopes.length === 0

  function toggleExtra(scope: ApiKeyScope): void {
    setSelectedExtras((current) =>
      current.includes(scope) ? current.filter((entry) => entry !== scope) : [...current, scope],
    )
  }

  function submit(event: FormEvent): void {
    event.preventDefault()

    if (nothingChosen) {
      return
    }

    createApiKey
      .runAsync({
        name: name.trim(),
        kind,
        ...(accessMode === 'full' ? { fullAccess: true } : { scopes: chosenScopes }),
      })
      .then(onCreated)
      .catch(() => undefined)
  }

  function toggleFullAccess(): void {
    setSelectedCustom([])
    setSelectedExtras([])
    setShowCustom(false)

    if (accessMode === 'full') {
      setAccessMode('presets')
      setSelectedPresets(API_KEY_DEFAULT_SCOPES)

      return
    }

    setAccessMode('full')
    setSelectedPresets([])
  }

  function togglePreset(scope: ApiKeyScope): void {
    setAccessMode('presets')
    setSelectedCustom([])
    setShowCustom(false)
    setSelectedPresets((current) =>
      current.includes(scope) ? current.filter((entry) => entry !== scope) : [...current, scope],
    )
  }

  function toggleCustom(scope: ApiKeyScope): void {
    setAccessMode('custom')
    setSelectedPresets([])
    setSelectedCustom((current) =>
      current.includes(scope) ? current.filter((entry) => entry !== scope) : [...current, scope],
    )
  }

  function isScopeChecked(scope: ApiKeyGranularScope): boolean {
    if (accessMode === 'custom') {
      return selectedCustom.includes(scope)
    }

    if (accessMode === 'presets') {
      return presetExpandedScopes.has(scope)
    }

    return false
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
      <div className="animate-slide-in max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-md border border-border bg-surface-raised p-5">
        <form onSubmit={submit}>
          <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
          <label className="mt-4 block">
            <span className="mb-1.5 block text-[12px] font-medium">Name</span>
            <input
              value={name}
              onChange={(event) => {
                setName(event.target.value)
              }}
              placeholder={namePlaceholder}
              required
              autoFocus
              className="w-full rounded-md border border-border bg-surface px-3 py-2 text-[13px] outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
            />
          </label>

          <fieldset className="mt-4">
            <legend className="mb-2 text-[12px] font-medium text-ink">Access</legend>
            <div className="space-y-2">
              {accessMode !== 'full' && (
                <div className="rounded-md border border-border p-3">
                  <p className="mb-2 text-[11px] font-medium tracking-wide text-ink-muted uppercase">
                    Presets
                  </p>
                  <div className="space-y-1.5">
                    {PRESET_OPTIONS.map((scope) => (
                      <label key={scope} className="flex items-center gap-2 text-[13px] text-ink">
                        <input
                          type="checkbox"
                          checked={accessMode === 'presets' && selectedPresets.includes(scope)}
                          onChange={() => {
                            togglePreset(scope)
                          }}
                        />
                        {API_KEY_SCOPE_LABELS[scope]}
                      </label>
                    ))}
                  </div>
                </div>
              )}
              {((accessMode === 'custom' && selectedCustom.length === 0) ||
                (accessMode === 'presets' && selectedPresets.length === 0)) && (
                <button
                  type="button"
                  onClick={() => {
                    setShowCustom((open) => !open)
                    if (!showCustom && accessMode !== 'custom') {
                      enterCustomMode([...presetExpandedScopes])
                    }
                  }}
                  className="text-[12px] font-medium text-accent hover:underline"
                >
                  {showCustom && accessMode === 'custom' ? 'Hide custom scopes' : 'Custom scopes…'}
                </button>
              )}
              {showScopeGrid && (
                <div className="space-y-3 rounded-md border border-border p-3">
                  {accessMode === 'presets' && (
                    <p className="text-[11px] text-ink-muted">
                      Included in the selected preset{selectedPresets.length === 1 ? '' : 's'}.
                    </p>
                  )}
                  {API_KEY_SCOPE_GROUPS.map((group) => (
                    <div key={group.label}>
                      <p className="mb-1.5 text-[11px] font-medium tracking-wide text-ink-muted uppercase">
                        {group.label}
                      </p>
                      <ScopeGroupTable
                        group={group}
                        disabled={accessMode === 'presets'}
                        isChecked={isScopeChecked}
                        onToggle={toggleCustom}
                      />
                    </div>
                  ))}
                  {accessMode === 'presets' && (
                    <button
                      type="button"
                      onClick={() => {
                        enterCustomMode([...presetExpandedScopes])
                        setShowCustom(true)
                      }}
                      className="text-[12px] font-medium text-accent hover:underline"
                    >
                      Switch to custom scopes…
                    </button>
                  )}
                </div>
              )}
              {accessMode !== 'full' && (
                <div role="group" aria-label="Extra permissions" className="rounded-md border border-border p-3">
                  <p aria-hidden className="mb-2 text-[11px] font-medium tracking-wide text-ink-muted uppercase">
                    Extra permissions
                  </p>
                  <div className="space-y-2">
                    {offeredExtras.map((scope) => (
                      <label key={scope} className="flex items-start gap-2 text-[13px] text-ink">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={selectedExtras.includes(scope)}
                          onChange={() => {
                            toggleExtra(scope)
                          }}
                        />
                        <span>
                          {API_KEY_SCOPE_LABELS[scope]}
                          <span className="block text-[11px] text-ink-muted">{apiKeyScopeRisk(scope)}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
              <div className="rounded-md border border-warning/40 bg-warning-soft p-3">
                <label className="flex items-center gap-2 text-[13px] font-medium text-ink">
                  <input type="checkbox" checked={accessMode === 'full'} onChange={toggleFullAccess} />
                  Full access
                </label>
                <p className="mt-1 text-[11px] text-warning">
                  {kind === 'workspace'
                    ? 'A full-access workspace key can do everything an admin can in this workspace: delete records, change the handbook, and manage members, keys and webhooks.'
                    : 'A full-access personal key can do everything you can do in this workspace, now and after your role changes. That includes deleting records.'}{' '}
                  Choose it only for a program that you control completely.
                </p>
              </div>
            </div>
            <p id={hintId} className="mt-2 text-[11px] text-ink-faint">
              {nothingChosen
                ? 'Choose at least one permission, or full access.'
                : 'Write includes read for the same resource, and does not include delete. Presets cover many scopes at once. No preset includes an extra permission.'}
            </p>
          </fieldset>

          {createApiKey.error !== null && (
            <div className="mt-3">
              <ErrorPanel error={createApiKey.error} />
            </div>
          )}

          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md px-3 py-2 text-[12px] font-medium text-ink-muted hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={createApiKey.isPending || nothingChosen}
              // The hint says why the button is off. A screen reader reads it
              // with the button, which is otherwise only greyed out.
              aria-describedby={nothingChosen ? hintId : undefined}
              className="rounded-md bg-accent px-3.5 py-2 text-[12px] font-semibold text-accent-fg hover:bg-accent-hover disabled:opacity-50"
            >
              {createApiKey.isPending ? 'Creating…' : 'Create'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

/**
 * One block of the custom scope grid: a row per resource, with a column for
 * each verb the block has. A cell the resource lacks stays empty.
 */
function ScopeGroupTable({
  group,
  disabled,
  isChecked,
  onToggle,
}: {
  readonly group: ApiKeyScopeGroup
  readonly disabled: boolean
  readonly isChecked: (scope: ApiKeyGranularScope) => boolean
  readonly onToggle: (scope: ApiKeyGranularScope) => void
}): React.JSX.Element {
  const hasWrite = group.resources.some((row) => row.write !== undefined)
  const hasDelete = group.resources.some((row) => row.delete !== undefined)

  function box(scope: ApiKeyGranularScope | undefined): React.JSX.Element | null {
    if (scope === undefined) {
      return null
    }

    // Named by the full label, so a screen reader hears "People (read)" and
    // not only the column the box sits under.
    return (
      <input
        type="checkbox"
        aria-label={API_KEY_SCOPE_LABELS[scope]}
        checked={isChecked(scope)}
        disabled={disabled}
        onChange={() => {
          onToggle(scope)
        }}
      />
    )
  }

  return (
    <table aria-label={group.label} className={`w-full text-[12px] ${disabled ? 'text-ink-muted' : 'text-ink'}`}>
      <thead>
        <tr className="text-[11px] font-medium text-ink-muted">
          <th scope="col" className="pb-1 text-left font-medium">
            Resource
          </th>
          <th scope="col" className="pb-1 text-center font-medium">
            Read
          </th>
          {hasWrite && (
            <th scope="col" className="pb-1 text-center font-medium">
              Write
            </th>
          )}
          {hasDelete && (
            <th scope="col" className="pb-1 text-center font-medium">
              Delete
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {group.resources.map((row) => (
          <tr key={row.read} className="border-t border-border/60">
            <th scope="row" className="py-1.5 pr-3 text-left font-normal">
              {row.label}
            </th>
            <td className="text-center">{box(row.read)}</td>
            {hasWrite && <td className="text-center">{box(row.write)}</td>}
            {hasDelete && <td className="text-center">{box(row.delete)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function SecretOnce({
  apiKey,
  onDismiss,
}: {
  readonly apiKey: CreatedApiKey
  readonly onDismiss: () => void
}): React.JSX.Element {
  const endpoint = mcpEndpoint()
  const config = mcpClientConfig(endpoint, apiKey.secret)

  return (
    <div className="rounded-md border border-accent/40 bg-accent-soft px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-ink">Copy this key now. It is not shown again.</p>
          <code className="mt-2 block break-all rounded border border-border bg-surface px-3 py-2 font-mono text-[12px] text-ink">
            {apiKey.secret}
          </code>
        </div>
        <CopyButton value={apiKey.secret} label="Copy the API key" />
      </div>
      <div className="mt-4 flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-ink">MCP client config</p>
          <p className="mt-0.5 text-[12px] text-ink-muted">
            Paste into Claude, Cursor, or any MCP client. It connects to{' '}
            <code className="font-mono text-[12px] break-all">{endpoint}</code> with this key.
          </p>
          <pre className="bg-code-bg text-code-fg mt-2 overflow-x-auto rounded border border-border p-3 font-mono text-[12px] leading-relaxed">
            {config}
          </pre>
        </div>
        <CopyButton value={config} label="Copy the MCP client config" />
      </div>
      <button
        type="button"
        onClick={onDismiss}
        className="mt-2 text-[12px] font-medium text-accent hover:underline"
      >
        I have copied it
      </button>
    </div>
  )
}

/**
 * The scopes of a key that give no sensitive power, in a few words: each
 * preset by name, and the per-resource ones as a count.
 */
function formatScopeSummary(scopes: readonly ApiKeyScope[]): string {
  const plain = scopes.filter((scope) => !isSensitiveApiKeyScope(scope) || scope === 'write:all')
  const presets = plain.filter(isApiKeyPresetScope)
  const granular = plain.filter((scope) => !isApiKeyPresetScope(scope))
  const custom =
    presets.length === 0 ? `Custom (${String(granular.length)} scopes)` : `Custom (${String(granular.length)})`

  return [...presets.map((scope) => API_KEY_SCOPE_LABELS[scope]), ...(granular.length === 0 ? [] : [custom])].join(', ')
}

/**
 * What a key can reach, for the list. A sensitive power is always named and
 * never counted into "Custom": a count would hide that a key can delete
 * records or change the handbook. `write:all` stays in the words, and what it
 * holds that is sensitive is named beside it.
 */
function ScopeSummary({ scopes }: { readonly scopes: readonly ApiKeyScope[] }): React.JSX.Element {
  if (scopes.length === 0) {
    return <Chip tone="warning">Full access</Chip>
  }

  const sensitive = sensitiveApiKeyScopesHeld(scopes)

  return (
    <>
      {formatScopeSummary(scopes)}
      {sensitive.length > 0 && (
        <ul aria-label="Extra permissions" className="mt-1 flex flex-wrap gap-1">
          {sensitive.map((scope) => (
            <li key={scope}>
              <Chip tone="warning">{API_KEY_SCOPE_LABELS[scope]}</Chip>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function ApiKeyTable({
  keys,
  emptyMessage,
  onRevoke,
  isRevoking,
}: {
  readonly keys: readonly ApiKey[]
  readonly emptyMessage: string
  readonly onRevoke: (id: string) => void
  readonly isRevoking: boolean
}): React.JSX.Element {
  if (keys.length === 0) {
    return (
      <p className="rounded-md border border-border px-4 py-10 text-center text-[13px] text-ink-faint">
        {emptyMessage}
      </p>
    )
  }

  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-left text-[13px]">
        <thead>
          <tr className="border-b border-border bg-surface text-[11px] font-semibold tracking-wide text-ink-muted uppercase">
            <th className="px-4 py-2.5">Name</th>
            <th className="px-4 py-2.5">Scopes</th>
            <th className="px-4 py-2.5">Prefix</th>
            <th className="px-4 py-2.5">Created</th>
            <th className="px-4 py-2.5">Last used</th>
            <th className="px-4 py-2.5 text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((key) => (
            <ApiKeyRow key={key.id} apiKey={key} onRevoke={onRevoke} isRevoking={isRevoking} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ApiKeyRow({
  apiKey,
  onRevoke,
  isRevoking,
}: {
  readonly apiKey: ApiKey
  readonly onRevoke: (id: string) => void
  readonly isRevoking: boolean
}): React.JSX.Element {
  const [isConfirming, setIsConfirming] = useState(false)
  const timezone = useTimezone()

  return (
    <tr className="border-b border-border last:border-0">
      <td className="px-4 py-3 font-medium">{apiKey.name}</td>
      <td className="px-4 py-3 text-ink-muted">
        <ScopeSummary scopes={apiKey.scopes} />
      </td>
      <td className="px-4 py-3 font-mono text-[12px] text-ink-muted">{apiKey.displayPrefix}</td>
      <td className="px-4 py-3 text-ink-muted">{formatDate(apiKey.createdAt, timezone)}</td>
      <td className="px-4 py-3 text-ink-muted">
        {apiKey.lastUsedAt === null ? 'Never' : formatDate(apiKey.lastUsedAt, timezone)}
      </td>
      <td className="px-4 py-3 text-right">
        {isConfirming ? (
          <span className="inline-flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setIsConfirming(false)
              }}
              className="text-[12px] font-medium text-ink-muted hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isRevoking}
              onClick={() => {
                onRevoke(apiKey.id)
              }}
              className="text-[12px] font-medium text-danger hover:underline disabled:opacity-50"
            >
              {isRevoking ? 'Revoking…' : 'Revoke'}
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => {
              setIsConfirming(true)
            }}
            className="text-[12px] font-medium text-danger hover:underline"
          >
            Revoke
          </button>
        )}
      </td>
    </tr>
  )
}
