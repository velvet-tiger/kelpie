import {
  AGENT_RUN_STATUSES,
  AGENT_TASK_TARGET_TYPES,
  agentRunSchema,
  agentTaskDefinitionSchema,
  registeredAgentSchema,
  resolvedAgentTaskSchema,
} from '@kelpie/schemas'

import { crudRoutes, enumQuery, idQuery, pageQuery } from '../../lib/routeDescriptions.ts'
import type { NamedSchema, RouteDescription } from '../../lib/routeDescriptions.ts'
import { AGENT_SORTS, DEFAULT_AGENT_SORT, DEFAULT_RUN_SORT, RUN_SORTS } from './repository.ts'
import { createAgentBody, resolveBody, runBody, updateAgentBody } from './routes.ts'

const run: NamedSchema = { name: 'AgentRun', schema: agentRunSchema }

/** Agent tasks, runs and registered agents, as the OpenAPI document describes them. */
export const agentTasksRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/agent-tasks',
    operationId: 'agent_tasks_list',
    tag: 'Agent tasks',
    summary: 'List the built-in agent tasks',
    description: 'Not paged: `next_cursor` is always null.',
    query: [enumQuery('target_type', 'Keeps the tasks that run on this record type.', AGENT_TASK_TARGET_TYPES)],
    responses: [
      { status: 200, description: 'Every task.', page: { name: 'AgentTask', schema: agentTaskDefinitionSchema } },
    ],
  },
  {
    method: 'POST',
    path: '/agent-tasks/:taskId/resolve',
    operationId: 'agent_tasks_resolve',
    tag: 'Agent tasks',
    summary: 'Build the prompt of a task for one record',
    description:
      'A scoped key also needs the read scope of the target type, or `dashboard:read` for a workspace task.',
    body: { name: 'AgentTaskResolve', schema: resolveBody },
    responses: [
      {
        status: 200,
        description: 'The task with its prompt.',
        json: { name: 'ResolvedAgentTask', schema: resolvedAgentTaskSchema },
      },
    ],
  },
  {
    method: 'POST',
    path: '/agent-tasks/:taskId/run',
    operationId: 'agent_tasks_run',
    tag: 'Agent tasks',
    summary: 'Send a task to a registered agent',
    description:
      'Answers before the dispatch happens. Read the run to follow its status. A scoped key also needs the read scope of the target type and the write scope of everything the run may write, such as `notes:write`.',
    body: { name: 'AgentTaskRun', schema: runBody },
    responses: [{ status: 201, description: 'The queued run.', json: run }],
  },
  {
    method: 'GET',
    path: '/agent-runs',
    operationId: 'agent_runs_list',
    tag: 'Agent tasks',
    summary: 'List agent runs',
    query: [
      { ...idQuery('agent_id', 'Keeps the runs of this agent.'), repeatable: false },
      enumQuery('status', 'Keeps the runs in this state.', AGENT_RUN_STATUSES),
      ...pageQuery(RUN_SORTS, DEFAULT_RUN_SORT),
    ],
    responses: [{ status: 200, description: 'A page of runs.', page: run }],
  },
  {
    method: 'GET',
    path: '/agent-runs/:id',
    operationId: 'agent_runs_get',
    tag: 'Agent tasks',
    summary: 'Get an agent run',
    responses: [{ status: 200, description: 'The run.', json: run }],
  },
  ...crudRoutes({
    path: '/agents',
    operations: 'agents',
    tag: 'Registered agents',
    one: 'a registered agent',
    many: 'registered agents',
    record: { name: 'RegisteredAgent', schema: registeredAgentSchema },
    create: createAgentBody,
    update: updateAgentBody,
    sorts: AGENT_SORTS,
    defaultSort: DEFAULT_AGENT_SORT,
    notes: { update: 'A null `auth_header` clears the stored one. So does a new `endpoint` sent without an `auth_header`.' },
  }),
]
