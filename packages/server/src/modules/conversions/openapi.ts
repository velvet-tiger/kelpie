import { dealSchema, enquirySchema, opportunitySchema, partnershipSchema, raiseSchema } from '@kelpie/schemas'
import { z } from 'zod'

import type { NamedSchema, RouteDescription } from '../../lib/routeDescriptions.ts'

/** The new record, whose type is the `target_type` of the request. */
const convertedRecord: NamedSchema = {
  name: 'ConvertedPipelineRecord',
  schema: z.union([dealSchema, enquirySchema, opportunitySchema, raiseSchema, partnershipSchema]),
}

/** Describes `POST /v1/{pipeline}/:id/convert` for the module that mounts it. */
export function convertRoute(source: {
  readonly path: string
  readonly operations: string
  readonly tag: string
  readonly one: string
  readonly body: NamedSchema
}): RouteDescription {
  return {
    method: 'POST',
    path: `${source.path}/:id/convert`,
    operationId: `${source.operations}_convert`,
    tag: source.tag,
    summary: `Convert ${source.one} to another pipeline record`,
    description:
      'Creates a new record and keeps the source, whose `converted_to` then names the new one. A scoped key also needs the write scope of the target type.',
    body: source.body,
    responses: [{ status: 201, description: 'The new record, in the shape of its own type.', json: convertedRecord }],
  }
}
