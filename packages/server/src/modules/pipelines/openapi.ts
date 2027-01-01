import { PIPELINE_KINDS, pipelineStageSchema } from '@kelpie/schemas'
import { z } from 'zod'

import { crudRoutes, enumQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { DEFAULT_PIPELINE_STAGE_SORT, PIPELINE_STAGE_SORTS } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** `/v1/pipeline_stages`, as the OpenAPI document describes it. */
export const pipelinesRoutes: readonly RouteDescription[] = crudRoutes({
  path: '/pipeline_stages',
  operations: 'pipeline_stages',
  tag: 'Pipeline stages',
  one: 'a pipeline stage',
  many: 'pipeline stages',
  record: { name: 'PipelineStage', schema: pipelineStageSchema },
  create: createBody,
  update: updateBody,
  sorts: PIPELINE_STAGE_SORTS,
  defaultSort: DEFAULT_PIPELINE_STAGE_SORT,
  filters: [
    enumQuery('kind', 'Keeps the stages of this pipeline.', PIPELINE_KINDS),
  ],
  removeQuery: [
    {
      name: 'move_to',
      description: 'The stage of the same pipeline that takes the records of the deleted one.',
      schema: z.string().min(1),
    },
  ],
})
