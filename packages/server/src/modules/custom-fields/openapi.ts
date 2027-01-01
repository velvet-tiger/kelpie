import { CUSTOM_FIELD_OBJECT_TYPES, customFieldDefinitionSchema } from '@kelpie/schemas'

import { crudRoutes, enumQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { CUSTOM_FIELD_DEFINITION_SORTS, DEFAULT_CUSTOM_FIELD_DEFINITION_SORT } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** `/v1/custom_fields`, as the OpenAPI document describes it. */
export const customFieldsRoutes: readonly RouteDescription[] = crudRoutes({
  path: '/custom_fields',
  operations: 'custom_fields',
  tag: 'Custom fields',
  one: 'a custom field',
  many: 'custom fields',
  record: { name: 'CustomFieldDefinition', schema: customFieldDefinitionSchema },
  create: createBody,
  update: updateBody,
  sorts: CUSTOM_FIELD_DEFINITION_SORTS,
  defaultSort: DEFAULT_CUSTOM_FIELD_DEFINITION_SORT,
  filters: [
    termQuery(),
    enumQuery('object_type', 'Keeps the fields of this record type.', CUSTOM_FIELD_OBJECT_TYPES),
  ],
})
