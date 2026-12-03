import { BrowserRouter, Navigate, Route, Routes } from 'react-router'

import { ApiProvider } from '../api/ApiProvider.tsx'
import { EnvironmentBanner } from '../components/EnvironmentBanner.tsx'
import { Shell } from '../components/Shell.tsx'
import { CompaniesPage } from '../pages/CompaniesPage.tsx'
import { CompanyDetail } from '../pages/CompanyDetail.tsx'
import { DealDetail } from '../pages/DealDetail.tsx'
import { DealStageSettingsPage } from '../pages/DealStageSettingsPage.tsx'
import { DealsPage } from '../pages/DealsPage.tsx'
import { DecisionsPage } from '../pages/DecisionsPage.tsx'
import { SearchPage } from '../pages/SearchPage.tsx'
import { FormDetail } from '../pages/FormDetail.tsx'
import { BlockedSendersPage } from '../pages/forms/BlockedSendersPage.tsx'
import { SubmissionDetail } from '../pages/forms/SubmissionDetail.tsx'
import { FormsPage } from '../pages/FormsPage.tsx'
import { FundraisingPage } from '../pages/FundraisingPage.tsx'
import { HiringPage } from '../pages/HiringPage.tsx'
import { ListDetail } from '../pages/ListDetail.tsx'
import { ListsPage } from '../pages/ListsPage.tsx'
import { BulkJobDetail, BulkJobsPage } from '../pages/BulkJobsPage.tsx'
import { NotFoundPage } from '../pages/NotFoundPage.tsx'
import { EnquiriesPage } from '../pages/EnquiriesPage.tsx'
import { EnquiryDetail } from '../pages/EnquiryDetail.tsx'
import { EnquiryStageSettingsPage } from '../pages/EnquiryStageSettingsPage.tsx'
import { EventDetail } from '../pages/EventDetail.tsx'
import { EventsPage } from '../pages/EventsPage.tsx'
import { OpportunitiesPage } from '../pages/OpportunitiesPage.tsx'
import { OpportunityDetail } from '../pages/OpportunityDetail.tsx'
import { OpportunityStageSettingsPage } from '../pages/OpportunityStageSettingsPage.tsx'
import { PartnershipDetail } from '../pages/PartnershipDetail.tsx'
import { PartnershipStageSettingsPage } from '../pages/PartnershipStageSettingsPage.tsx'
import { PartnershipsPage } from '../pages/PartnershipsPage.tsx'
import { PeoplePage } from '../pages/PeoplePage.tsx'
import { PersonDetail } from '../pages/PersonDetail.tsx'
import { PlanningPage } from '../pages/PlanningPage.tsx'
import { RaiseDetail } from '../pages/RaiseDetail.tsx'
import { RaiseStageSettingsPage } from '../pages/RaiseStageSettingsPage.tsx'
import { RoleDetail } from '../pages/RoleDetail.tsx'
import { AccountLayout } from '../pages/account/AccountLayout.tsx'
import { ConnectedAppsPage } from '../pages/account/ConnectedAppsPage.tsx'
import { PersonalApiKeysPage } from '../pages/account/PersonalApiKeysPage.tsx'
import { PreferencesPage } from '../pages/account/PreferencesPage.tsx'
import { ProfilePage } from '../pages/account/ProfilePage.tsx'
import { SecurityPage } from '../pages/account/SecurityPage.tsx'
import { AiAdminPage } from '../pages/admin/AiAdminPage.tsx'
import { AiAccessPage } from '../pages/ai/AiAccessPage.tsx'
import { ApiKeysPage } from '../pages/admin/ApiKeysPage.tsx'
import { DataPage } from '../pages/admin/DataPage.tsx'
import { FieldsPage } from '../pages/admin/FieldsPage.tsx'
import { PrivacyPage } from '../pages/admin/PrivacyPage.tsx'
import { ModulesPage } from '../pages/admin/ModulesPage.tsx'
import { TeamPage } from '../pages/admin/TeamPage.tsx'
import { WebhooksPage } from '../pages/admin/WebhooksPage.tsx'
import { WorkspaceSettingsPage } from '../pages/admin/WorkspaceSettingsPage.tsx'
import { ForgotPasswordPage } from '../pages/auth/ForgotPasswordPage.tsx'
import { JoinPage } from '../pages/auth/JoinPage.tsx'
import { ConsentPage } from '../pages/oauth/ConsentPage.tsx'
import { ResetPasswordPage } from '../pages/auth/ResetPasswordPage.tsx'
import { SignInPage } from '../pages/auth/SignInPage.tsx'
import { SignUpPage } from '../pages/auth/SignUpPage.tsx'
import { VerifyEmailConfirmPage } from '../pages/auth/VerifyEmailConfirmPage.tsx'
import { VerifyEmailPendingPage } from '../pages/auth/VerifyEmailPendingPage.tsx'
import { DashboardPage } from '../pages/dashboard/DashboardPage.tsx'
import { HandbookLayout } from '../pages/handbook/HandbookPage.tsx'
import { HandbookStepPage } from '../pages/onboarding/HandbookStepPage.tsx'
import { InvitesStepPage } from '../pages/onboarding/InvitesStepPage.tsx'
import { ModulesStepPage } from '../pages/onboarding/ModulesStepPage.tsx'
import { OrganisationStepPage } from '../pages/onboarding/OrganisationStepPage.tsx'
import { WorkspaceStepPage } from '../pages/onboarding/WorkspaceStepPage.tsx'
import { UiExtensionProvider } from '../registry/UiExtensionProvider.tsx'
import type { RouteContribution } from '../registry/contributions.ts'
import { useModuleRoutes } from '../registry/context.ts'
import type { UiExtensions } from '../registry/registry.ts'
import { SessionGate } from './SessionGate.tsx'

/**
 * The whole application: providers, router, and the route table.
 *
 * It lives in `@kelpie/ui` rather than in `apps/kelpie` so the cloud assembly
 * gets the same application and differs only by the modules it registers. The
 * assembly's job is to build the registry and render this.
 *
 * Routes here are the ported pages. The mockup's other routes arrive with the
 * features behind them; module routes mount alongside through the registry.
 */

export interface KelpieAppProps {
  readonly extensions: UiExtensions
  /** Origin plus base path for the API. Defaults to same-origin `/v1`. */
  readonly baseUrl?: string
}

export function KelpieApp({ extensions, baseUrl }: KelpieAppProps): React.JSX.Element {
  return (
    <ApiProvider baseUrl={baseUrl}>
      <UiExtensionProvider extensions={extensions}>
        <BrowserRouter>
          {/* Above the router so the strip renders on the sign-in page as
              well as the main app. Nothing forces a height here: on
              production the banner returns null, and the Shell (or the sign-
              in layout) fills the viewport as it did before. On non-
              production the 20px strip stacks above them. */}
          <EnvironmentBanner />
          <AppRoutes />
        </BrowserRouter>
      </UiExtensionProvider>
    </ApiProvider>
  )
}

/**
 * A module route under `account/` renders inside `AccountLayout`, everything
 * else directly under the shell.
 *
 * The prefix is the whole rule, and it is what makes `nav.account` mean
 * anything: a module contributing a tab there needs its page to keep the tab
 * strip, and a route mounted as a sibling of `account` would lose it the moment
 * the tab was clicked. Core's own account pages are nested for the same reason.
 */
const ACCOUNT_PREFIX = 'account/'

function isAccountRoute(route: RouteContribution): boolean {
  return route.path.startsWith(ACCOUNT_PREFIX)
}

function AppRoutes(): React.JSX.Element {
  const moduleRoutes = useModuleRoutes()
  const accountRoutes = moduleRoutes.filter(isAccountRoute)
  const shellRoutes = moduleRoutes.filter((route) => !isAccountRoute(route))

  return (
    <Routes>
      {/* Signed out, or on the way to being signed in. Route names are the
          mockup's. */}
      <Route path="/login" element={<SignInPage />} />
      <Route path="/signup" element={<SignUpPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      {/* Outside the gate: an invitee may have no workspace yet, and this is how
          they get one. Same for the first onboarding step, and for the two
          verification pages, all of which are what the gate sends an account
          with no workspace to. */}
      <Route path="/join" element={<JoinPage />} />
      {/* An MCP client's OAuth consent. Handles its own sign-in redirect, as
          /join does, so the request survives it. */}
      <Route path="/consent/:requestId" element={<ConsentPage />} />
      <Route path="/onboarding/workspace" element={<WorkspaceStepPage />} />
      <Route path="/verify-email" element={<VerifyEmailConfirmPage />} />
      <Route path="/verify-email/pending" element={<VerifyEmailPendingPage />} />

      <Route element={<SessionGate />}>
        {/* Inside the gate and outside the Shell: these steps need the workspace
            that step 1 created, and none of them is a place to start navigating
            the app from. */}
        <Route path="/onboarding/organisation" element={<OrganisationStepPage />} />
        <Route path="/onboarding/modules" element={<ModulesStepPage />} />
        <Route path="/onboarding/invites" element={<InvitesStepPage />} />
        <Route path="/onboarding/handbook" element={<HandbookStepPage />} />

        <Route element={<Shell />}>
          {/* The mockup's default route, and where the shell's wordmark goes. */}
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="search" element={<SearchPage />} />
          <Route path="people" element={<PeoplePage />} />
          <Route path="people/:id" element={<PersonDetail />} />
          <Route path="hiring" element={<HiringPage />} />
          <Route path="hiring/:id" element={<RoleDetail />} />
          <Route path="companies" element={<CompaniesPage />} />
          <Route path="companies/:id" element={<CompanyDetail />} />
          <Route path="deals" element={<DealsPage />} />
          <Route path="deals/settings" element={<DealStageSettingsPage />} />
          <Route path="deals/:id" element={<DealDetail />} />
          <Route path="opportunities" element={<OpportunitiesPage />} />
          <Route path="opportunities/settings" element={<OpportunityStageSettingsPage />} />
          <Route path="opportunities/:id" element={<OpportunityDetail />} />
          <Route path="enquiries" element={<EnquiriesPage />} />
          <Route path="enquiries/settings" element={<EnquiryStageSettingsPage />} />
          <Route path="enquiries/:id" element={<EnquiryDetail />} />
          <Route path="fundraising" element={<FundraisingPage />} />
          <Route path="fundraising/settings" element={<RaiseStageSettingsPage />} />
          <Route path="fundraising/:id" element={<RaiseDetail />} />
          <Route path="events" element={<EventsPage />} />
          <Route path="events/:id" element={<EventDetail />} />
          <Route path="partnerships" element={<PartnershipsPage />} />
          <Route path="partnerships/settings" element={<PartnershipStageSettingsPage />} />
          <Route path="partnerships/:id" element={<PartnershipDetail />} />
          <Route path="lists" element={<ListsPage />} />
          <Route path="lists/:id" element={<ListDetail />} />
          <Route path="planning" element={<PlanningPage />} />
          <Route path="bulk-jobs" element={<BulkJobsPage />} />
          <Route path="bulk-jobs/:id" element={<BulkJobDetail />} />
          <Route path="decisions" element={<DecisionsPage />} />
          <Route path="forms" element={<FormsPage />} />
          <Route path="forms/blocked-senders" element={<BlockedSendersPage />} />
          <Route path="forms/:id/submissions/:submissionId" element={<SubmissionDetail />} />
          <Route path="forms/:id" element={<FormDetail />} />
          {/* The optional segment is the mockup's: /handbook opens the first page. */}
          <Route path="handbook" element={<HandbookLayout />} />
          <Route path="handbook/:pageId" element={<HandbookLayout />} />
          <Route path="ai" element={<AiAccessPage />} />
          <Route path="admin" element={<Navigate to="/admin/workspace" replace />} />
          <Route path="admin/workspace" element={<WorkspaceSettingsPage />} />
          <Route path="admin/team" element={<TeamPage />} />
          <Route path="admin/fields" element={<FieldsPage />} />
          <Route path="admin/privacy" element={<PrivacyPage />} />
          <Route path="admin/data" element={<DataPage />} />
          <Route path="admin/api-keys" element={<ApiKeysPage />} />
          <Route path="admin/ai" element={<AiAdminPage />} />
          {/* MCP moved out of Admin: every member can open the AI page. */}
          <Route path="admin/mcp" element={<Navigate to="/ai" replace />} />
          <Route path="admin/webhooks" element={<WebhooksPage />} />
          <Route path="admin/modules" element={<ModulesPage />} />
          {/* The mockup's own shape: /account opens the first tab. */}
          <Route path="account" element={<AccountLayout />}>
            <Route index element={<Navigate to="/account/profile" replace />} />
            <Route path="profile" element={<ProfilePage />} />
            <Route path="security" element={<SecurityPage />} />
            <Route path="preferences" element={<PreferencesPage />} />
            <Route path="api-keys" element={<PersonalApiKeysPage />} />
            <Route path="connected-apps" element={<ConnectedAppsPage />} />
            {accountRoutes.map((route) => (
              <Route
                key={route.path}
                path={route.path.slice(ACCOUNT_PREFIX.length)}
                element={route.element}
              />
            ))}
          </Route>
          {shellRoutes.map((route) => (
            <Route key={route.path} path={route.path} element={route.element} />
          ))}
          {/* Last so every named route above wins first. Nested here rather than
              outside the gate, so a signed-out visitor is redirected to /login by
              `SessionGate` before this ever renders, and a signed-in one keeps the
              Shell's nav instead of landing on a bare page with no way back in. */}
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  )
}
