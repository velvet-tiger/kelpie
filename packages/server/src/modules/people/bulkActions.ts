import type { BulkActionRegistry } from '../../runtime/bulkActions.ts'
import { setFieldAction } from '../bulkActionTargets.ts'
import { updateBody } from './routes.ts'
import type { PeopleService } from './service.ts'

/**
 * Bulk actions on people. Each sets one agent field through the people
 * service's own update, so the rules, the activity and the event are those
 * of a single edit. The params are the update body's own fields.
 */
export function registerPeopleBulkActions(registry: BulkActionRegistry, service: PeopleService): void {
  registry.action(
    setFieldAction({
      key: 'people.set_relationship',
      label: 'Set relationship warmth',
      targetType: 'person',
      params: updateBody.pick({ relationship: true }).required(),
      get: (actor, id) => service.get(actor, id),
      isSet: (person, params) => person.relationship === params.relationship,
      write: (actor, id, params) => service.update(actor, id, { relationship: params.relationship }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'people.set_influence',
      label: 'Set influence',
      targetType: 'person',
      params: updateBody.pick({ influence: true }).required(),
      get: (actor, id) => service.get(actor, id),
      isSet: (person, params) => person.influence === params.influence,
      write: (actor, id, params) => service.update(actor, id, { influence: params.influence }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'people.set_preferred_channel',
      label: 'Set preferred channel',
      targetType: 'person',
      params: updateBody.pick({ preferred_channel: true }).required(),
      get: (actor, id) => service.get(actor, id),
      isSet: (person, params) => person.preferredChannel === params.preferred_channel,
      write: (actor, id, params) => service.update(actor, id, { preferredChannel: params.preferred_channel }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'people.set_do_not_contact',
      label: 'Set do not contact',
      targetType: 'person',
      params: updateBody.pick({ do_not_contact: true }).required(),
      get: (actor, id) => service.get(actor, id),
      isSet: (person, params) => person.doNotContact === params.do_not_contact,
      write: (actor, id, params) => service.update(actor, id, { doNotContact: params.do_not_contact }),
    }),
  )
}
