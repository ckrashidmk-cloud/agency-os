import { Toaster } from "@/components/ui/toaster"
import { ConfirmDialogHost } from "@/components/ConfirmDialog";
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClientInstance } from '@/lib/query-client'
import { Suspense } from 'react';
import { BrowserRouter as Router, Route, Routes, Navigate } from 'react-router-dom';
import PageNotFound from './lib/PageNotFound';
import { AuthProvider } from '@/lib/AuthContext';
import ScrollToTop from './components/ScrollToTop';
import ProtectedRoute from '@/components/ProtectedRoute';
import Layout from '@/components/Layout';
import { AdminRoute, CustomerRoute, DefaultLandingRoute, FeatureRoute, StaffRoute } from '@/components/WorkspaceRouteGuard';
import { WorkspaceSettingsProvider } from '@/lib/WorkspaceSettingsContext';
import CustomerLayout from '@/components/CustomerLayout';
import PageLoader from '@/components/PageLoader';
import { NewVersionBanner, PageErrorBoundary } from '@/components/NewVersionNotice';
import { lazyPage } from '@/lib/lazyPage';
import { isDevelopmentAuthBypass } from "@/lib/supabaseClient";
import TestEnvironmentBar from "@/components/TestEnvironmentBar";
// Pages are split into their own files and downloaded when first opened.
// Auth pages
const Login = lazyPage(() => import('@/pages/Login'));
const AuthCallback = lazyPage(() => import('@/pages/AuthCallback'));
const Register = lazyPage(() => import('@/pages/Register'));
const ForgotPassword = lazyPage(() => import('@/pages/ForgotPassword'));
const ResetPassword = lazyPage(() => import('@/pages/ResetPassword'));
const AcceptInvitation = lazyPage(() => import('@/pages/AcceptInvitation'));
const AcceptCustomerInvitation = lazyPage(() => import('@/pages/AcceptCustomerInvitation'));
// App pages
const Dashboard = lazyPage(() => import('@/pages/Dashboard'));
const MyDay = lazyPage(() => import('@/pages/MyDay'));
const Tasks = lazyPage(() => import('@/pages/Tasks'));
const TimeTracking = lazyPage(() => import('@/pages/TimeTracking'));
const StatusReports = lazyPage(() => import('@/pages/StatusReports'));
const Staff = lazyPage(() => import('@/pages/Staff'));
const Clients = lazyPage(() => import('@/pages/Clients'));
const Projects = lazyPage(() => import('@/pages/Projects'));
const Proposals = lazyPage(() => import('@/pages/Proposals'));
const Leads = lazyPage(() => import('@/pages/Leads'));
const ProposalEditor = lazyPage(() => import('@/pages/ProposalEditor'));
const InvoiceEditor = lazyPage(() => import('@/pages/InvoiceEditor'));
const Invoices = lazyPage(() => import('@/pages/Invoices'));
const RecurringInvoices = lazyPage(() => import('@/pages/RecurringInvoices'));
const RecurringExpenses = lazyPage(() => import('@/pages/RecurringExpenses'));
const ClientRequests = lazyPage(() => import('@/pages/ClientRequests'));
const RecurringInvoiceEditor = lazyPage(() => import('@/pages/RecurringInvoiceEditor'));
const Statements = lazyPage(() => import('@/pages/Statements'));
const FinancialReports = lazyPage(() => import('@/pages/FinancialReports'));
const Payroll = lazyPage(() => import('@/pages/Payroll'));
const Financials = lazyPage(() => import('@/pages/Financials'));
const Workflows = lazyPage(() => import('@/pages/Workflows'));
const WorkflowBuilder = lazyPage(() => import('@/pages/WorkflowBuilder'));
const BrandingSettings = lazyPage(() => import('@/pages/BrandingSettings'));
const ContentCalendar = lazyPage(() => import('@/pages/ContentCalendar'));
const Services = lazyPage(() => import('@/pages/Services'));
const Targets = lazyPage(() => import('@/pages/Targets'));
const Settings = lazyPage(() => import('@/pages/Settings'));
const CustomerJobs = lazyPage(() => import('@/pages/CustomerJobs'));
const CustomerJobDetail = lazyPage(() => import('@/pages/CustomerJobDetail'));
const CustomerProfile = lazyPage(() => import('@/pages/CustomerProfile'));
const CustomerContent = lazyPage(() => import('@/pages/CustomerContent'));
const RequestLink = lazyPage(() => import('@/pages/RequestLink'));

const AuthenticatedApp = () => (
  <Suspense fallback={<PageLoader fullScreen />}>
    <Routes>
      <Route path="/login" element={isDevelopmentAuthBypass ? <Navigate to="/" replace /> : <Login />} />
      <Route path="/auth/callback" element={isDevelopmentAuthBypass ? <Navigate to="/" replace /> : <AuthCallback />} />
      <Route path="/register" element={isDevelopmentAuthBypass ? <Navigate to="/" replace /> : <Register />} />
      <Route path="/forgot-password" element={isDevelopmentAuthBypass ? <Navigate to="/" replace /> : <ForgotPassword />} />
      <Route path="/reset-password" element={isDevelopmentAuthBypass ? <Navigate to="/" replace /> : <ResetPassword />} />
      <Route path="/invite/accept" element={isDevelopmentAuthBypass ? <Navigate to="/" replace /> : <AcceptInvitation />} />
      {/* Public: a client's quick request link. No login; it can only send. */}
      <Route path="/r/:code" element={<RequestLink />} />
      <Route path="/portal/invite/accept" element={isDevelopmentAuthBypass ? <Navigate to="/" replace /> : <AcceptCustomerInvitation />} />
      <Route element={<ProtectedRoute unauthenticatedElement={<Navigate to="/login" replace />} />}>
        <Route element={<CustomerRoute />}>
          <Route element={<CustomerLayout />}>
            <Route path="/portal/jobs" element={<CustomerJobs />} />
            <Route path="/portal/jobs/:jobId" element={<CustomerJobDetail />} />
            <Route path="/portal/profile" element={<CustomerProfile />} />
            <Route path="/portal/content" element={<CustomerContent />} />
          </Route>
        </Route>
        <Route element={<StaffRoute />}>
          <Route element={<Layout />}>
          <Route path="/" element={<DefaultLandingRoute><FeatureRoute feature="dashboard"><Dashboard /></FeatureRoute></DefaultLandingRoute>} />
          <Route path="/my-day" element={<FeatureRoute feature="my-day"><MyDay /></FeatureRoute>} />
          <Route path="/tasks" element={<FeatureRoute feature="tasks"><Tasks /></FeatureRoute>} />
          <Route path="/client-requests" element={<FeatureRoute feature="client-requests"><ClientRequests /></FeatureRoute>} />
          <Route path="/time" element={<FeatureRoute feature="time"><TimeTracking /></FeatureRoute>} />
          <Route path="/reports" element={<FeatureRoute feature="reports"><StatusReports /></FeatureRoute>} />
          <Route path="/staff" element={<FeatureRoute feature="staff"><Staff /></FeatureRoute>} />
          <Route path="/clients" element={<FeatureRoute feature="clients"><Clients /></FeatureRoute>} />
          <Route path="/projects" element={<FeatureRoute feature="projects"><Projects /></FeatureRoute>} />
          <Route path="/leads" element={<FeatureRoute feature="leads"><Leads /></FeatureRoute>} />
          <Route path="/proposals" element={<AdminRoute><FeatureRoute feature="proposals"><Proposals /></FeatureRoute></AdminRoute>} />
          <Route path="/proposals/:id" element={<AdminRoute><FeatureRoute feature="proposals"><ProposalEditor /></FeatureRoute></AdminRoute>} />
          <Route path="/invoices" element={<AdminRoute><FeatureRoute feature="invoices"><Invoices /></FeatureRoute></AdminRoute>} />
          <Route path="/invoices/:id" element={<AdminRoute><FeatureRoute feature="invoices"><InvoiceEditor /></FeatureRoute></AdminRoute>} />
          <Route path="/recurring-invoices" element={<AdminRoute><FeatureRoute feature="invoices"><RecurringInvoices /></FeatureRoute></AdminRoute>} />
          <Route path="/recurring-invoices/:id" element={<AdminRoute><FeatureRoute feature="invoices"><RecurringInvoiceEditor /></FeatureRoute></AdminRoute>} />
          <Route path="/statements" element={<AdminRoute><FeatureRoute feature="invoices"><Statements /></FeatureRoute></AdminRoute>} />
          <Route path="/financials" element={<AdminRoute><FeatureRoute feature="financials"><Financials /></FeatureRoute></AdminRoute>} />
          <Route path="/recurring-expenses" element={<AdminRoute><FeatureRoute feature="financials"><RecurringExpenses /></FeatureRoute></AdminRoute>} />
          <Route path="/payroll" element={<FeatureRoute feature="payroll"><Payroll /></FeatureRoute>} />
          <Route path="/financial-reports" element={<AdminRoute><FeatureRoute feature="financials"><FinancialReports /></FeatureRoute></AdminRoute>} />
          {/* Staff: the same page, with only their own time and task reports. */}
          <Route path="/time-reports" element={<FeatureRoute feature="financials"><FinancialReports /></FeatureRoute>} />
          <Route path="/workflows" element={<AdminRoute><FeatureRoute feature="workflows"><Workflows /></FeatureRoute></AdminRoute>} />
          <Route path="/workflows/:id" element={<AdminRoute><FeatureRoute feature="workflows"><WorkflowBuilder /></FeatureRoute></AdminRoute>} />
          <Route path="/branding" element={<AdminRoute><FeatureRoute feature="branding"><BrandingSettings /></FeatureRoute></AdminRoute>} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/settings/:section" element={<Settings />} />
          <Route path="/content-calendar" element={<FeatureRoute feature="content-calendar"><ContentCalendar /></FeatureRoute>} />
          <Route path="/services" element={<FeatureRoute feature="services"><Services /></FeatureRoute>} />
          <Route path="/targets" element={<FeatureRoute feature="targets"><Targets /></FeatureRoute>} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<PageNotFound />} />
    </Routes>
  </Suspense>
);

function App() {

  return (
    <AuthProvider>
      <TestEnvironmentBar />
      <WorkspaceSettingsProvider>
        <QueryClientProvider client={queryClientInstance}>
          <Router future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <ScrollToTop />
            <PageErrorBoundary fullScreen>
              <AuthenticatedApp />
            </PageErrorBoundary>
          </Router>
          <Toaster />
          <ConfirmDialogHost />
          <NewVersionBanner />
        </QueryClientProvider>
      </WorkspaceSettingsProvider>
    </AuthProvider>
  )
}

export default App