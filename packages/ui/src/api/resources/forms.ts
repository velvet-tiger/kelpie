import {
  createFormBody,
  formBlockedSenderBody,
  formBlockedSenderSchema,
  formBody,
  formSchema,
  formSubmissionMarkedSpamSchema,
  formSubmissionSchema,
  formSubmissionsDeletedSchema,
  markFormSubmissionSpamBody,
} from '@kelpie/schemas'
import type {
  CreateFormInput,
  Form,
  FormBlockedSender,
  FormBlockedSenderInput,
  FormFieldInput,
  FormInput,
  FormSubmission,
  FormSubmissionLinkTarget,
  FormSubmissionMarkedSpam,
  FormSubmissionsDeleted,
  FormSubmissionStatus,
  MarkFormSubmissionSpamInput,
} from '@kelpie/schemas'
import {
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'

import { isRecord } from '../json.ts'
import type { QueryParameters } from '../client.ts'
import { ApiError } from '../client.ts'
import { useApiClient } from '../context.ts'
import { toError } from '../errors.ts'
import { createResourceHooks, usePagedList } from '../resource.ts'
import type {
  MutationResult,
  RecordListResult,
  RecordResult,
  UpdateArguments,
} from '../resource.ts'

/**
 * `/v1/forms`: embeddable inbound capture.
 *
 * A form carries its fields, so there is no separate field resource and no
 * per-field write. The whole list goes back on every save, which is what a drag
 * reorder sends as well. Each saved field goes with its id and keeps it; the
 * server treats a list identical to the stored one as no write at all.
 *
 * A submit writes People, Companies, Positions and Deals, so those lists go
 * stale whenever a form changes — not because editing a form touches them, but
 * because the submissions tab links straight to records the CRM lists cache.
 */

/**
 * Everything about a form except its fields.
 *
 * The field list is excluded because the shared update hook merges the request
 * into the cached record optimistically, and a request carries *drafts*: no
 * positions, and no id for a field just added, both assigned server-side.
 * Merging those in would put a field with no id on screen for as long as the
 * PATCH takes, and the builder addresses fields by id. `useUpdateFormFields` handles that half.
 */
export type FormSettingsInput = Omit<FormInput, 'fields'>

const forms = createResourceHooks<Form, CreateFormInput, FormSettingsInput>({
  name: 'forms',
  path: '/forms',
  decode: formSchema.parse,
  createBody: createFormBody,
  updateBody: formBody,
})

export interface FormFilters {
  /** Matches a form's name and its description. */
  readonly term?: string | undefined
  readonly status?: 'active' | 'paused' | undefined
  /** `field` ascending, `-field` descending. Only `name`, `created_at`, `updated_at` are sortable. */
  readonly sort?: string | undefined
}

function formQuery(filters: FormFilters): QueryParameters {
  return { q: filters.term, status: filters.status, sort: filters.sort }
}

export function useForms(filters: FormFilters = {}): RecordListResult<Form> {
  return forms.useList(formQuery(filters))
}

export function useForm(id: string | undefined): RecordResult<Form> {
  return forms.useRecord(id)
}

export function useCreateForm(): MutationResult<CreateFormInput, Form> {
  return forms.useCreate()
}

export function useUpdateForm(): MutationResult<UpdateArguments<FormSettingsInput>, Form> {
  return forms.useUpdate()
}

export interface UpdateFieldsArguments {
  readonly id: string
  readonly fields: readonly FormFieldInput[]
}

/**
 * Replaces a form's field list.
 *
 * Deliberately not optimistic. The response is the authority on what the list
 * became: the server assigns every field id and position from the array's order,
 * and answers with the stored list unchanged when it matches what was already
 * there. Writing the response into the cache is what turns the builder's local
 * ids into real ones.
 */
export function useUpdateFormFields(): MutationResult<UpdateFieldsArguments, Form> {
  const client = useApiClient()
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: ({ id, fields }: UpdateFieldsArguments) =>
      client.patch(`/forms/${id}`, formBody({ fields }), formSchema.parse),
    onSuccess: (form) => {
      queryClient.setQueryData(['forms', 'detail', form.id], form)
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['forms', 'list'] })
    },
  })

  return {
    run: (input) => {
      mutation.mutate(input)
    },
    runAsync: (input) => mutation.mutateAsync(input),
    isPending: mutation.isPending,
    error: toError(mutation.error),
  }
}

export interface UpdateSlugArguments {
  readonly id: string
  readonly slug: string
}

/**
 * The shared write behind both slug hooks.
 *
 * Not optimistic: a slug can be refused (`409` when another form in the
 * workspace has it), and the Embed tab must not show a URL that never existed.
 * On success the embed snippets are refetched, because the slug is in every URL
 * they hold.
 */
function useSlugMutation<Input>(
  write: (input: Input) => Promise<Form>,
): MutationResult<Input, Form> {
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: write,
    onSuccess: (form) => {
      queryClient.setQueryData(['forms', 'detail', form.id], form)
      void queryClient.invalidateQueries({ queryKey: ['forms', 'embed', form.id] })
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['forms', 'list'] })
    },
  })

  return {
    run: (input) => {
      mutation.mutate(input)
    },
    runAsync: (input) => mutation.mutateAsync(input),
    isPending: mutation.isPending,
    error: toError(mutation.error),
  }
}

/** Sets a slug the user chose. Every existing embed of the form stops working. */
export function useUpdateFormSlug(): MutationResult<UpdateSlugArguments, Form> {
  const client = useApiClient()

  return useSlugMutation(({ id, slug }: UpdateSlugArguments) =>
    client.patch(`/forms/${id}`, formBody({ slug }), formSchema.parse),
  )
}

/** Replaces the slug with a random one the server makes. Every existing embed stops working. */
export function useRegenerateFormSlug(): MutationResult<string, Form> {
  const client = useApiClient()

  return useSlugMutation((id: string) =>
    client.post(`/forms/${id}/regenerate-slug`, {}, formSchema.parse),
  )
}

export interface DuplicateFormArguments {
  readonly id: string
  /** Absent copies the form as `<name> (copy)`. */
  readonly name?: string | undefined
}

/**
 * Copies a form with its fields and settings. The copy starts paused, with a new
 * slug.
 *
 * Not optimistic: the copy has no id until the server makes one, and the page
 * opens the copy from the answer. The list is refetched so the copy shows in it.
 */
export function useDuplicateForm(): MutationResult<DuplicateFormArguments, Form> {
  const client = useApiClient()
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: ({ id, name }: DuplicateFormArguments) =>
      client.post(`/forms/${id}/duplicate`, name === undefined ? {} : { name }, formSchema.parse),
    onSuccess: (form) => {
      queryClient.setQueryData(['forms', 'detail', form.id], form)
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['forms', 'list'] })
    },
  })

  return {
    run: (input) => {
      mutation.mutate(input)
    },
    runAsync: (input) => mutation.mutateAsync(input),
    isPending: mutation.isPending,
    error: toError(mutation.error),
  }
}

/** Deletes the form, and by cascade its fields and its submissions. */
export function useDeleteForm(): MutationResult<string, void> {
  return forms.useRemove()
}

/**
 * One form's submissions, newest first.
 *
 * Written out rather than built from `createResourceHooks`, because the path
 * carries the form id: `GET /v1/forms/:id/submissions`. Every other resource in
 * this package is a top-level collection with a fixed path, and generalising the
 * factory for the one nested list would complicate five modules to shorten one.
 * The result shape is the same, so a page cannot tell the difference.
 *
 * `status` picks the list: `accepted` is what arrived, `spam` is what the spam
 * check held. They are two lists on the server too, never one.
 */
export function useFormSubmissions(
  formId: string | undefined,
  status: FormSubmissionStatus = 'accepted',
): RecordListResult<FormSubmission> {
  return usePagedList<FormSubmission>({
    queryKey: ['forms', 'submissions', formId ?? '', 'status', status],
    path: `/forms/${formId ?? ''}/submissions`,
    decode: formSubmissionSchema.parse,
    query: { status },
    enabled: formId !== undefined,
  })
}

export interface ReleaseSubmissionArguments {
  readonly formId: string
  readonly submissionId: string
}

/** The CRM lists a released submission can add a record to or change one in. */
const RELEASE_TOUCHES = [
  'people',
  'companies',
  'positions',
  'deals',
  'opportunities',
  'partnerships',
  'enquiries',
] as const

/**
 * Releases a submission the spam check held.
 *
 * Not optimistic: the response is the submission with the records the submit
 * rules made, and none of that is known before the server runs them. A release
 * is a whole submit, so the CRM lists it can write to go stale with it.
 */
export function useReleaseFormSubmission(): MutationResult<
  ReleaseSubmissionArguments,
  FormSubmission
> {
  const client = useApiClient()
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: ({ formId, submissionId }: ReleaseSubmissionArguments) =>
      client.post(
        `/forms/${formId}/submissions/${submissionId}/release`,
        {},
        formSubmissionSchema.parse,
      ),
    onSuccess: (submission) => {
      void queryClient.invalidateQueries({
        queryKey: ['forms', 'submissions', submission.formId],
      })
      for (const name of RELEASE_TOUCHES) {
        void queryClient.invalidateQueries({ queryKey: [name] })
      }
    },
  })

  return {
    run: (input) => {
      mutation.mutate(input)
    },
    runAsync: (input) => mutation.mutateAsync(input),
    isPending: mutation.isPending,
    error: toError(mutation.error),
  }
}

export interface MarkSubmissionSpamArguments extends MarkFormSubmissionSpamInput {
  readonly formId: string
  readonly submissionId: string
}

/**
 * Marks an accepted submission as spam, the opposite of a release.
 *
 * Not optimistic: the request can delete records and can be refused for any
 * one of them. The answer is the held submission, written into its own read,
 * so the page shows the spam notice at once. A refusal refetches the
 * submission: a 409 means somebody else marked or released it, and the page
 * must show what it is now. The CRM lists the deletes can
 * touch go stale, and so does the block list when the sender was blocked.
 */
export function useMarkFormSubmissionSpam(): MutationResult<
  MarkSubmissionSpamArguments,
  FormSubmissionMarkedSpam
> {
  const client = useApiClient()
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: ({ formId, submissionId, ...input }: MarkSubmissionSpamArguments) =>
      client.post(
        `/forms/${formId}/submissions/${submissionId}/mark-spam`,
        markFormSubmissionSpamBody(input),
        formSubmissionMarkedSpamSchema.parse,
      ),
    onSuccess: ({ submission, deletedRecordIds, blockedSender }) => {
      queryClient.setQueryData(
        ['forms', 'submissions', submission.formId, submission.id],
        submission,
      )
      void queryClient.invalidateQueries({
        queryKey: ['forms', 'submissions', submission.formId],
        predicate: (query) => query.queryKey[3] !== submission.id,
      })
      void queryClient.invalidateQueries({ queryKey: ['form-submissions'] })

      if (deletedRecordIds.length > 0) {
        for (const name of RELEASE_TOUCHES) {
          void queryClient.invalidateQueries({ queryKey: [name] })
        }
      }

      if (blockedSender !== null) {
        void queryClient.invalidateQueries({ queryKey: BLOCKED_SENDERS_KEY })
      }
    },
    onError: (_error, { formId }) => {
      void queryClient.invalidateQueries({ queryKey: ['forms', 'submissions', formId] })
    },
  })

  return {
    run: (input) => {
      mutation.mutate(input)
    },
    runAsync: (input) => mutation.mutateAsync(input),
    isPending: mutation.isPending,
    error: toError(mutation.error),
  }
}

/** The React Query key of the block list, and the prefix of every page of it. */
const BLOCKED_SENDERS_KEY = ['form-blocked-senders'] as const

/** The workspace's blocked senders, newest first: `GET /v1/form-blocked-senders`. */
export function useFormBlockedSenders(): RecordListResult<FormBlockedSender> {
  return usePagedList<FormBlockedSender>({
    queryKey: [...BLOCKED_SENDERS_KEY, 'list'],
    path: '/form-blocked-senders',
    decode: formBlockedSenderSchema.parse,
    query: {},
  })
}

/**
 * Blocks an address. Not optimistic: the server normalises the address and
 * answers with the row that already blocks it when there is one, so the
 * refetch is what shows the list as it is.
 */
export function useCreateFormBlockedSender(): MutationResult<
  FormBlockedSenderInput,
  FormBlockedSender
> {
  const client = useApiClient()
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: (input: FormBlockedSenderInput) =>
      client.post('/form-blocked-senders', formBlockedSenderBody(input), formBlockedSenderSchema.parse),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: BLOCKED_SENDERS_KEY })
    },
  })

  return {
    run: (input) => {
      mutation.mutate(input)
    },
    runAsync: (input) => mutation.mutateAsync(input),
    isPending: mutation.isPending,
    error: toError(mutation.error),
  }
}

/** Unblocks an address. Submissions already held stay held. */
export function useDeleteFormBlockedSender(): MutationResult<string, void> {
  const client = useApiClient()
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: (id: string) => client.delete(`/form-blocked-senders/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: BLOCKED_SENDERS_KEY })
    },
  })

  return {
    run: (input) => {
      mutation.mutate(input)
    },
    runAsync: (input) => mutation.mutateAsync(input),
    isPending: mutation.isPending,
    error: toError(mutation.error),
  }
}

export interface DeleteSubmissionsArguments {
  readonly formId: string
  readonly submissionIds: readonly string[]
}

/**
 * Deletes one or more of a form's submissions, with
 * `POST /v1/forms/:id/submissions/delete`. One route for one row and for many,
 * so the table and the detail page share a hook.
 *
 * Not optimistic: a submission list is paged, and a page with rows taken out
 * would show a short page until the refetch. The records a submission linked
 * stay, so only the submission lists go stale, the per-record ones included.
 */
export function useDeleteFormSubmissions(): MutationResult<
  DeleteSubmissionsArguments,
  FormSubmissionsDeleted
> {
  const client = useApiClient()
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: ({ formId, submissionIds }: DeleteSubmissionsArguments) =>
      client.post(
        `/forms/${formId}/submissions/delete`,
        { ids: submissionIds },
        formSubmissionsDeletedSchema.parse,
      ),
    onSuccess: ({ deletedIds }, { formId }) => {
      // A deleted submission's own read is dropped, not refetched: a refetch
      // answers 404, and the detail page would show "not found" before it
      // navigates away.
      const gone = new Set(deletedIds)

      for (const id of deletedIds) {
        queryClient.removeQueries({ queryKey: ['forms', 'submissions', formId, id], exact: true })
      }
      void queryClient.invalidateQueries({
        queryKey: ['forms', 'submissions', formId],
        predicate: (query) => !gone.has(String(query.queryKey[3])),
      })
      void queryClient.invalidateQueries({ queryKey: ['form-submissions'] })
    },
  })

  return {
    run: (input) => {
      mutation.mutate(input)
    },
    runAsync: (input) => mutation.mutateAsync(input),
    isPending: mutation.isPending,
    error: toError(mutation.error),
  }
}

/**
 * Submissions that touched one record, newest first.
 *
 * Powers the Forms tab on every record type a submission can name (person,
 * company, position, deal, opportunity, partnership, enquiry). Returns an
 * empty page for a record no submission has ever named — the server does no
 * per-target existence check, so a stale id reads the same as a real one.
 */
export function useFormSubmissionsForRecord(
  targetType: FormSubmissionLinkTarget | undefined,
  targetId: string | undefined,
): RecordListResult<FormSubmission> {
  return usePagedList<FormSubmission>({
    queryKey: ['form-submissions', 'by-target', targetType ?? '', targetId ?? ''],
    path: '/form-submissions',
    decode: formSubmissionSchema.parse,
    query: { target_type: targetType, target_id: targetId },
    enabled: targetType !== undefined && targetId !== undefined,
  })
}

/**
 * One submission on a form.
 *
 * Nested under the form rather than a top-level collection: a submission id is
 * only meaningful with its form (the field labels live there), and the path
 * mirrors the list endpoint above it.
 */
export function useFormSubmission(
  formId: string | undefined,
  submissionId: string | undefined,
): RecordResult<FormSubmission> {
  const client = useApiClient()
  const result = useQuery({
    queryKey: ['forms', 'submissions', formId ?? '', submissionId ?? ''],
    queryFn: () =>
      client.get(
        `/forms/${formId ?? ''}/submissions/${submissionId ?? ''}`,
        formSubmissionSchema.parse,
      ),
    enabled: formId !== undefined && submissionId !== undefined,
  })

  return {
    record: result.data,
    isLoading: result.isPending && formId !== undefined && submissionId !== undefined,
    isNotFound: result.error instanceof ApiError && result.error.status === 404,
    error: toError(result.error),
  }
}

/** What a customer pastes into their site, built server-side from the request origin. */
export interface EmbedSnippets {
  /** Standalone hosted page (brand chrome). */
  readonly url: string
  /** Bare document the iframe snippets load (fields only). */
  readonly embedUrl: string
  readonly iframeSnippet: string
  readonly scriptSnippet: string
  /** Where a site's own form posts JSON answers. Built from the slug, so it moves when the slug does. */
  readonly submitUrl: string
  /** Where a site's own form gets a spam-check token, when the form requires the check. */
  readonly tokenUrl: string
}

function decodeSnippets(value: unknown): EmbedSnippets {
  if (
    !isRecord(value) ||
    typeof value.url !== 'string' ||
    typeof value.embed_url !== 'string' ||
    typeof value.iframe_snippet !== 'string' ||
    typeof value.script_snippet !== 'string' ||
    typeof value.submit_url !== 'string' ||
    typeof value.token_url !== 'string'
  ) {
    throw new TypeError('Expected an embed snippet response')
  }

  return {
    url: value.url,
    embedUrl: value.embed_url,
    iframeSnippet: value.iframe_snippet,
    scriptSnippet: value.script_snippet,
    submitUrl: value.submit_url,
    tokenUrl: value.token_url,
  }
}

export interface EmbedSnippetsResult {
  readonly snippets: EmbedSnippets | undefined
  readonly isLoading: boolean
  readonly error: Error | null
}

/**
 * The embed URL and snippets for one form.
 *
 * Fetched rather than built here: the URL depends on the origin the API is
 * reached at, which the server knows from the request and the browser only
 * happens to share today. A cloud deployment serving the app and the API from
 * different hosts would make a locally-built URL wrong.
 */
export function useFormEmbed(formId: string | undefined): EmbedSnippetsResult {
  const client = useApiClient()
  const result = useQuery({
    queryKey: ['forms', 'embed', formId ?? ''],
    queryFn: () => client.get(`/forms/${formId ?? ''}/embed`, decodeSnippets),
    enabled: formId !== undefined,
  })

  return {
    snippets: result.data,
    isLoading: result.isPending && formId !== undefined,
    error: toError(result.error),
  }
}
