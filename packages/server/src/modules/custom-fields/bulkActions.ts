import { CUSTOM_FIELD_OBJECT_TYPES, customFieldWireValue } from '@kelpie/schemas'
import type { BulkActionTargetType, CustomFieldObjectType } from '@kelpie/schemas'
import { z } from 'zod'

import type { Actor } from '../../lib/actor.ts'
import { requireWorkspaceId } from '../../lib/actor.ts'
import { AppError } from '../../lib/errors.ts'
import { MAX_ID_LENGTH } from '../../lib/fieldLimits.ts'
import type { BulkActionRegistry, BulkRecordOutcome } from '../../runtime/bulkActions.ts'
import type { Queryable } from '../../runtime/transaction.ts'
import { findDefinition } from './repository.ts'
import type { CustomFieldDefinitionRecord } from './repository.ts'
import { sameCustomFieldValue, validateCustomFieldValue } from './values.ts'

/**
 * `core.set_custom_field`: one custom field set to one value on many records.
 *
 * Registered here because the definition and its value rules live here. The
 * write goes through each record type's own service (its `customFields`
 * capability), so the value is checked again and the change is filed as a
 * single edit is. A record that already holds the value is skipped.
 */

const params = z.strictObject({
  field_id: z.string().min(1).max(MAX_ID_LENGTH),
  // Null clears the field, as on a single edit.
  value: customFieldWireValue.nullable(),
})

type SetCustomFieldParams = z.infer<typeof params>

function isCustomFieldObjectType(targetType: BulkActionTargetType): targetType is CustomFieldObjectType {
  return CUSTOM_FIELD_OBJECT_TYPES.some((objectType) => objectType === targetType)
}

/**
 * The field the params name, checked against the job's type.
 *
 * @throws AppError 404 when no such field is in the workspace, 422 when it
 *   belongs to another record type or the value does not fit it.
 */
async function requireDefinition(
  db: Queryable,
  actor: Actor,
  targetType: BulkActionTargetType,
  fieldId: string,
): Promise<CustomFieldDefinitionRecord> {
  const definition = await findDefinition(db, requireWorkspaceId(actor), fieldId)

  if (definition === undefined) {
    throw AppError.notFound('Custom field not found')
  }

  if (definition.objectType !== targetType) {
    throw AppError.validationFailed(`That field is not a ${targetType} field`, [
      { field: 'field_id', message: `It belongs to ${definition.objectType} records` },
    ])
  }

  return definition
}

export function registerCustomFieldsBulkActions(registry: BulkActionRegistry, db: Queryable): void {
  registry.action<SetCustomFieldParams>({
    key: 'core.set_custom_field',
    label: 'Set field',
    targetTypes: CUSTOM_FIELD_OBJECT_TYPES,
    params,
    scope: 'write',
    destructive: false,
    appliesTo: (target) => target.capabilities.customFields !== undefined,
    // Once here, so a bad field or value is one refusal at create, not a failure per record.
    check: async (actor, targetType, input) => {
      const definition = await requireDefinition(db, actor, targetType, input.field_id)

      if (input.value !== null) validateCustomFieldValue(definition, input.value)
    },
    run: async (actor, targetType, recordId, input): Promise<BulkRecordOutcome> => {
      const target = registry.findTarget(targetType)
      const customFields = target?.capabilities.customFields

      if (customFields === undefined || !isCustomFieldObjectType(targetType)) {
        throw new Error(`"${targetType}" has no custom fields`)
      }

      // Read for each record: the field may have been renamed or deleted since
      // the job was created, and the service refuses a key that is gone.
      const definition = await requireDefinition(db, actor, targetType, input.field_id)
      const stored = (await customFields.read(actor, recordId))[definition.key]
      const wanted = input.value === null ? undefined : validateCustomFieldValue(definition, input.value)

      if (sameCustomFieldValue(stored, wanted)) return { result: 'skipped', reason: 'unchanged' }

      await customFields.write(actor, recordId, definition.key, input.value)

      return { result: 'succeeded' }
    },
  })
}
