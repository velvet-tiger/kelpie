export { KelpieApp } from './app/KelpieApp.tsx'
export type { KelpieAppProps } from './app/KelpieApp.tsx'

export { ServiceStatus } from './ServiceStatus.tsx'
export type { ServiceStatusProps } from './ServiceStatus.tsx'

export { ApiError, createApiClient } from './api/client.ts'
export type { ApiClient, ApiClientOptions, Decoder, ErrorDetail, Page, QueryParameters } from './api/client.ts'

export { ApiProvider } from './api/ApiProvider.tsx'
export type { ApiProviderProps } from './api/ApiProvider.tsx'

export { useApiClient } from './api/context.ts'
export { toError } from './api/errors.ts'
export { createQueryClient } from './api/queryClient.ts'
export { createResourceHooks, DEFAULT_PAGE_SIZE, usePagedList } from './api/resource.ts'
export type {
  ListOptions,
  MutationResult,
  Paged,
  PagedListInput,
  RecordListResult,
  RecordResult,
  ResourceDefinition,
  ResourceHooks,
  UpdateArguments,
} from './api/resource.ts'

export {
  useCompanies,
  useCompany,
  useCreateCompany,
  useDeleteCompany,
  useUpdateCompany,
} from './api/resources/companies.ts'
export type { CompanyFilters, CreateCompanyInput } from './api/resources/companies.ts'

export {
  useCreatePerson,
  useDeletePerson,
  usePeople,
  usePerson,
  useUpdatePerson,
} from './api/resources/people.ts'
export type { CreatePersonInput, PeopleFilters } from './api/resources/people.ts'

export {
  useCreateEvent,
  useDeleteEvent,
  useEvent,
  useEvents,
  useUpdateEvent,
} from './api/resources/events.ts'
export type { EventFilters } from './api/resources/events.ts'

export {
  useAttendances,
  useCreateAttendance,
  useDeleteAttendance,
  useUpdateAttendance,
} from './api/resources/attendances.ts'
export type { AttendanceFilters } from './api/resources/attendances.ts'

export { useEventAssociationsFor } from './api/resources/eventAssociations.ts'
export type { EventAssociationsResult } from './api/resources/eventAssociations.ts'

export {
  useCreatePosition,
  useDeletePosition,
  usePositions,
  useUpdatePositionTitle,
} from './api/resources/positions.ts'
export type { PositionFilters, PositionTitleUpdate } from './api/resources/positions.ts'

export {
  MAX_PAGE_SIZE,
  useCreatePlanItem,
  useDeletePlanItem,
  usePlanItems,
  usePlanItemsForRecords,
  useRecordPlanItems,
  useUpdatePlanItem,
} from './api/resources/planItems.ts'
export type { PlanItemFilters } from './api/resources/planItems.ts'

export {
  useCreateDecision,
  useDecisions,
  useDeleteDecision,
  useUpdateDecision,
} from './api/resources/decisions.ts'
export type { DecisionFilters } from './api/resources/decisions.ts'

export {
  useAcceptInvite,
  useAccountWorkspaces,
  useConfirmPasswordReset,
  useCreateWorkspace,
  useLogIn,
  useLogOut,
  useRequestPasswordReset,
  useSession,
  useSignUp,
  useSwitchWorkspace,
} from './api/resources/session.ts'
export type { AccountWorkspacesState, SessionState } from './api/resources/session.ts'

export { fetchServiceHealth } from './api/health.ts'
export type { HealthRequestOptions, ServiceHealth } from './api/health.ts'

export { AgentTasks } from './components/AgentTasks.tsx'
export type { AgentTasksProps } from './components/AgentTasks.tsx'
export { Chip } from './components/Chip.tsx'
export type { ChipProps, ChipTone } from './components/Chip.tsx'
export { ColumnPicker } from './components/ColumnPicker.tsx'
export type { ColumnPickerOption, ColumnPickerProps } from './components/ColumnPicker.tsx'
export { DataTable } from './components/DataTable.tsx'
export type { Column, DataTableGroup, DataTableProps } from './components/DataTable.tsx'
export { DecisionsPanel } from './components/DecisionsPanel.tsx'
export type { DecisionsPanelProps } from './components/DecisionsPanel.tsx'
export { DeleteRecord } from './components/DeleteRecord.tsx'
export type { DeleteRecordProps } from './components/DeleteRecord.tsx'
export { EntitySearch } from './components/EntitySearch.tsx'
export type { EntitySearchProps, SearchOption } from './components/EntitySearch.tsx'
export { InlineEdit } from './components/InlineEdit.tsx'
export type { InlineEditProps } from './components/InlineEdit.tsx'
export { FilterBar, PageHeader } from './components/PageHeader.tsx'
export type { FilterBarProps, PageHeaderProps } from './components/PageHeader.tsx'
export { Paginator } from './components/Paginator.tsx'
export type { PaginatorProps } from './components/Paginator.tsx'
export { PhonesField } from './components/PhonesField.tsx'
export type { PhonesFieldProps } from './components/PhonesField.tsx'
export { PlanAttention, RelatedPlanAttention } from './components/PlanAttention.tsx'
export type { PlanAttentionProps } from './components/PlanAttention.tsx'
export { PlanPanel } from './components/PlanPanel.tsx'
export type { PlanPanelProps } from './components/PlanPanel.tsx'
export { ErrorPanel, LoadingPanel, NotFoundPanel } from './components/QueryState.tsx'
export type { ErrorPanelProps } from './components/QueryState.tsx'
export { RecordTabs } from './components/RecordTabs.tsx'
export type { RecordTabDescriptor, RecordTabsProps } from './components/RecordTabs.tsx'
export { AddButton, SectionHeader } from './components/SectionHeader.tsx'
export type { AddButtonProps, SectionHeaderProps } from './components/SectionHeader.tsx'
export { Shell } from './components/Shell.tsx'
export { SidebarField } from './components/SidebarField.tsx'
export type { SidebarFieldProps } from './components/SidebarField.tsx'
export { AddressSidebarLink, AddressesField } from './components/AddressesField.tsx'
export type { AddressSidebarLinkProps, AddressesFieldProps } from './components/AddressesField.tsx'
export { CountrySearch } from './components/CountrySearch.tsx'
export type { CountrySearchProps } from './components/CountrySearch.tsx'
export { SocialNetworkIcon, SocialNetworkName } from './components/SocialNetworkIcon.tsx'
export type {
  SocialNetworkIconProps,
  SocialNetworkNameProps,
} from './components/SocialNetworkIcon.tsx'
export { SocialProfileIcons, SocialProfilesField } from './components/SocialProfilesField.tsx'
export type {
  SocialProfileIconsProps,
  SocialProfilesFieldProps,
} from './components/SocialProfilesField.tsx'
export { SummaryBlock } from './components/SummaryBlock.tsx'
export type { SummaryBlockProps } from './components/SummaryBlock.tsx'
export { TimezoneSearch } from './components/TimezoneSearch.tsx'
export type { TimezoneSearchProps } from './components/TimezoneSearch.tsx'

export { CompaniesPage } from './pages/CompaniesPage.tsx'
export { CompanyDetail } from './pages/CompanyDetail.tsx'
export { DecisionsPage } from './pages/DecisionsPage.tsx'
export { EventDetail } from './pages/EventDetail.tsx'
export { EventsPage } from './pages/EventsPage.tsx'
export { PeoplePage } from './pages/PeoplePage.tsx'
export { PersonDetail } from './pages/PersonDetail.tsx'
export { PlanningPage } from './pages/PlanningPage.tsx'
// The controls a module contributing a sign-in method builds its button from,
// so it matches the form beside it without copying class names.
export { AuthDivider, AuthLinkButton } from './pages/auth/AuthForm.tsx'
export { safeNext } from './pages/auth/nextPath.ts'
export { ForgotPasswordPage } from './pages/auth/ForgotPasswordPage.tsx'
export { JoinPage } from './pages/auth/JoinPage.tsx'
export { ResetPasswordPage } from './pages/auth/ResetPasswordPage.tsx'
export { SignInPage } from './pages/auth/SignInPage.tsx'
export { SignUpPage } from './pages/auth/SignUpPage.tsx'
export { HandbookStepPage } from './pages/onboarding/HandbookStepPage.tsx'
export { InvitesStepPage } from './pages/onboarding/InvitesStepPage.tsx'
export { OrganisationStepPage } from './pages/onboarding/OrganisationStepPage.tsx'
export { WorkspaceStepPage } from './pages/onboarding/WorkspaceStepPage.tsx'

export {
  DUE_BUCKETS,
  addDays,
  byDateThenTitle,
  dueBucketFor,
  isOpen,
  monthBounds,
  nextOpenByTarget,
  nextOpenPlanItem,
  planAttention,
  planStatusTone,
  toIsoDay,
  todayIso,
} from './lib/plan.ts'
export type { DueBucketId, PlanAttention as PlanAttentionSummary } from './lib/plan.ts'

export { useListView } from './lib/listView.ts'
export type { ListViewController } from './lib/listView.ts'

export { applyTheme, getStoredTheme, resolveTheme, setStoredTheme, watchSystemTheme } from './lib/theme.ts'
export type { ThemePreference } from './lib/theme.ts'

export { EXTENSIBLE_RECORD_TYPES, NAV_SLOTS } from './registry/contributions.ts'
export type {
  AdminTab,
  AgentRunner,
  AgentRunnerAvailability,
  AgentRunnerProgress,
  AuthMethod,
  AuthMethodContext,
  DashboardCard,
  ExtensibleAdminPage,
  ExtensibleRecordType,
  NavItem,
  NavSlot,
  PersonIntakeProvider,
  PersonIntakeWizardProps,
  RecordContext,
  RecordSidebarCard,
  RecordTab,
  RouteContribution,
  UserMenuItem,
  UserMenuItemContext,
} from './registry/contributions.ts'

export { defineOverridable } from './registry/overridable.ts'
export type { Overridable } from './registry/overridable.ts'

export { NO_UI_MODULES, UiModuleError, inSlotOrder, registerUiModules } from './registry/registry.ts'
export type { UiExtensions, UiModule, UiModuleContext } from './registry/registry.ts'

export {
  useAdminTabs,
  useAgentRunner,
  useAuthMethods,
  useDashboardCards,
  useModuleRoutes,
  useNavItems,
  useOverridable,
  usePersonIntakeProvider,
  useRecordSidebarCards,
  useRecordTabs,
  useUiExtensions,
  useUserMenuItems,
} from './registry/context.ts'

export { UiExtensionProvider } from './registry/UiExtensionProvider.tsx'

// The side drawer AI work runs in. Shell provides it; a module or page opens a
// task in it with `useAiDrawer().open(task)`.
export { useAiDrawer } from './components/aiDrawerState.ts'
export type { AiDrawerControls, AiDrawerState, AiDrawerTask } from './components/aiDrawerState.ts'
export type { UiExtensionProviderProps } from './registry/UiExtensionProvider.tsx'

// The optional `ai` module's UI. An assembly that lists `createAiModule()` on
// the server lists `aiUi` in its `uiModules`.
export { aiUi } from './modules/ai.tsx'
export { AiRunLogTab, AiSettingsTab } from './pages/admin/AiPage.tsx'
export { useAiRuns, useAiSettings, useDisableAi, useSaveAiSettings } from './api/resources/ai.ts'
