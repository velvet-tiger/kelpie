import {
  aiRunSchema,
  aiSettingsSchema,
  personIntakeApplyResponseWireSchema,
  personIntakeRunStartedWireSchema,
  personIntakeRunWireSchema,
} from '@kelpie/schemas'

import { NO_CONTENT, pageQuery } from '../../lib/routeDescriptions.ts'
import type { NamedSchema, ResponseDescription, RouteDescription } from '../../lib/routeDescriptions.ts'
import { applyBody, identifyBody, researchBody } from './intakeRoutes.ts'
import { DEFAULT_RUN_SORT, RUN_SORTS } from './repository.ts'
import { settingsInput } from './routes.ts'

const settings: NamedSchema = { name: 'AiSettings', schema: aiSettingsSchema }
const run: NamedSchema = { name: 'AiRun', schema: aiRunSchema }

const intakeStarted: ResponseDescription = {
  status: 202,
  description: 'Started. Read the run until it settles.',
  json: { name: 'PersonIntakeRunStarted', schema: personIntakeRunStartedWireSchema },
}

/** `/v1/ai`, as the OpenAPI document describes it. */
export const aiRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/ai/settings',
    operationId: 'ai_settings_get',
    tag: 'AI',
    summary: 'Get the AI settings of the workspace',
    responses: [{ status: 200, description: 'The settings. The provider key is never returned.', json: settings }],
  },
  {
    method: 'POST',
    path: '/ai/settings',
    operationId: 'ai_settings_save',
    tag: 'AI',
    summary: 'Turn AI on, or change its settings',
    body: { name: 'AiSettingsSave', schema: settingsInput, optional: true },
    responses: [{ status: 200, description: 'The settings after the change.', json: settings }],
  },
  {
    method: 'DELETE',
    path: '/ai/settings',
    operationId: 'ai_settings_delete',
    tag: 'AI',
    summary: 'Turn AI off',
    responses: [NO_CONTENT],
  },
  {
    method: 'GET',
    path: '/ai/runs',
    operationId: 'ai_runs_list',
    tag: 'AI',
    summary: 'List AI runs',
    query: pageQuery(RUN_SORTS, DEFAULT_RUN_SORT),
    responses: [{ status: 200, description: 'A page of runs.', page: run }],
  },
  {
    method: 'GET',
    path: '/ai/runs/:id',
    operationId: 'ai_runs_get',
    tag: 'AI',
    summary: 'Get an AI run',
    responses: [{ status: 200, description: 'The run.', json: run }],
  },
  {
    method: 'POST',
    path: '/ai/person-intake/identify',
    operationId: 'person_intake_identify',
    tag: 'AI',
    summary: 'Find who some pasted notes are about',
    description:
      'A scoped key also needs `people:read`, or the run fails.',
    body: { name: 'PersonIntakeIdentify', schema: identifyBody },
    responses: [intakeStarted],
  },
  {
    method: 'POST',
    path: '/ai/person-intake/research',
    operationId: 'person_intake_research',
    tag: 'AI',
    summary: 'Research an identified person and propose records',
    description:
      'A scoped key also needs `companies:read`, or the run can fail when it looks for the company. With `existing_person_id` it also needs `people:read` and `positions:read`.',
    errors: [404],
    body: { name: 'PersonIntakeResearch', schema: researchBody },
    responses: [intakeStarted],
  },
  {
    method: 'GET',
    path: '/ai/person-intake/runs/:id',
    operationId: 'person_intake_run_get',
    tag: 'AI',
    summary: 'Get a person intake run',
    description: 'Only the caller that started a run can read it.',
    responses: [
      { status: 200, description: 'The run.', json: { name: 'PersonIntakeRun', schema: personIntakeRunWireSchema } },
    ],
  },
  {
    method: 'POST',
    path: '/ai/person-intake/apply',
    operationId: 'person_intake_apply',
    tag: 'AI',
    summary: 'Write the chosen records',
    description:
      'Each item has its own result. One that fails does not undo the others. Each `key` is unique. At most one item is a person, and its `key` is `person`. A scoped key also needs the write scope of the record type of each item, or that item fails. A company item that names an existing company needs only `companies:read`.',
    body: { name: 'PersonIntakeApply', schema: applyBody },
    responses: [
      {
        status: 200,
        description: 'A result for each item.',
        json: { name: 'PersonIntakeApplyResult', schema: personIntakeApplyResponseWireSchema },
      },
    ],
  },
]
