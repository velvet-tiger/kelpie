import type { FormField, FormSubmission } from '@kelpie/schemas'
import { useState } from 'react'

import { useMarkFormSubmissionSpam } from '../../api/resources/forms.ts'
import { ErrorPanel } from '../../components/QueryState.tsx'
import { blockSenderStartsTicked, markSpamRecordChoices, submittedEmail } from './markSpamChoices.ts'
import type { MarkSpamRecordChoice } from './markSpamChoices.ts'

/**
 * The confirmation for marking an accepted submission as spam.
 *
 * Each linked record has a box. A record the submission created starts
 * ticked; one it matched, or one nobody recorded, starts clear, because a
 * delete cannot be undone. A company starts clear even when created, because
 * its delete takes every position at it. Blocking the sender is offered only
 * when the submission has an email answer, and starts ticked only when the
 * submission created the person (`markSpamChoices.ts`).
 */
export function MarkSpamPanel({
  fields,
  submission,
  nameById,
  onClose,
}: {
  /** The form's current fields, to find the email answer. */
  readonly fields: readonly Pick<FormField, 'id' | 'mapTo'>[]
  readonly submission: FormSubmission
  readonly nameById: ReadonlyMap<string, string>
  readonly onClose: () => void
}): React.JSX.Element {
  const markSpam = useMarkFormSubmissionSpam()
  const choices = markSpamRecordChoices(submission, nameById)
  const email = submittedEmail(fields, submission)
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () => new Set(choices.filter((choice) => choice.ticked).map((choice) => choice.id)),
  )
  const blockIsSafe = blockSenderStartsTicked(submission)
  const [blockSender, setBlockSender] = useState(email !== null && blockIsSafe)

  function toggle(id: string): void {
    setTicked((current) => {
      const next = new Set(current)

      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }

      return next
    })
  }

  return (
    <div className="mt-4 rounded-md border border-border bg-surface-raised p-4">
      <p className="text-[13px] font-medium text-ink">Mark this submission as spam</p>
      <p className="mt-0.5 text-[12px] text-ink-muted">
        Kelpie holds it with your other spam and unlinks its records. Releasing it later is not
        an undo: Kelpie runs the form again, so it creates new records and sends the emails again.
        Records you keep now stay unlinked.
      </p>

      {choices.length > 0 && (
        <fieldset className="mt-3">
          <legend className="text-[12px] font-medium text-ink-muted">
            Delete the records it linked
          </legend>
          <ul className="mt-1.5 space-y-1.5">
            {choices.map((choice) => (
              <RecordChoice
                key={choice.id}
                choice={choice}
                checked={ticked.has(choice.id)}
                onToggle={() => {
                  toggle(choice.id)
                }}
              />
            ))}
          </ul>
          <p className="mt-1.5 text-[12px] text-ink-faint">
            A record you leave unticked stays in your CRM. A deleted record cannot be restored.
          </p>
        </fieldset>
      )}

      {email !== null && (
        <label className="mt-3 flex items-start gap-2 text-[13px] text-ink">
          <input
            type="checkbox"
            checked={blockSender}
            onChange={(event) => {
              setBlockSender(event.target.checked)
            }}
            className="mt-0.5 h-3.5 w-3.5 rounded border-border text-accent focus:ring-accent"
          />
          <span>
            Block <span className="font-medium">{email}</span> from future submissions
            {!blockIsSafe && (
              <span className="block text-[12px] text-warning">
                This address may belong to a real contact. Someone can type another person's
                address into a form.
              </span>
            )}
          </span>
        </label>
      )}

      <p className="mt-3 text-[12px] text-ink-muted">
        Emails this submission already sent cannot be unsent.
      </p>

      {markSpam.error !== null && (
        <div className="mt-3">
          <ErrorPanel error={markSpam.error} />
        </div>
      )}

      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          disabled={markSpam.isPending}
          className="rounded-md px-2.5 py-1 text-[12px] font-medium text-ink-muted hover:text-ink disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={markSpam.isPending}
          onClick={() => {
            markSpam
              .runAsync({
                formId: submission.formId,
                submissionId: submission.id,
                deleteRecordIds: choices
                  .filter((choice) => ticked.has(choice.id))
                  .map((choice) => choice.id),
                blockSender: email !== null && blockSender,
              })
              .then(onClose)
              .catch(() => undefined)
          }}
          className="rounded-md bg-danger px-3 py-1.5 text-[12px] font-semibold text-danger-fg transition hover:opacity-90 disabled:opacity-50"
        >
          {markSpam.isPending ? 'Marking…' : 'Mark as spam'}
        </button>
      </div>
    </div>
  )
}

/** What the confirmation says beside a record, by whether this submission made it. */
const ORIGIN_NOTES: Readonly<Record<MarkSpamRecordChoice['origin'], string>> = {
  created: 'This submission created it.',
  matched: 'It was in your CRM before this submission.',
  unknown: 'Kelpie did not record whether this submission created it. Check before you delete.',
}

function RecordChoice({
  choice,
  checked,
  onToggle,
}: {
  readonly choice: MarkSpamRecordChoice
  readonly checked: boolean
  readonly onToggle: () => void
}): React.JSX.Element {
  return (
    <li>
      <label className="flex items-start gap-2 text-[13px] text-ink">
        <input
          type="checkbox"
          checked={checked}
          onChange={onToggle}
          className="mt-0.5 h-3.5 w-3.5 rounded border-border text-accent focus:ring-accent"
        />
        <span>
          {choice.label}
          <span
            className={`block text-[12px] ${choice.origin === 'unknown' ? 'text-warning' : 'text-ink-faint'}`}
          >
            {ORIGIN_NOTES[choice.origin]}
          </span>
          {choice.widens && (
            <span className="block text-[12px] text-warning">
              Deleting a company removes every position at it, including other people's.
            </span>
          )}
        </span>
      </label>
    </li>
  )
}
