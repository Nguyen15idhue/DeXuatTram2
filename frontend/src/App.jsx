import { lazy, Suspense } from "react";
import {
  BrowserRouter as Router,
  Routes,
  Route,
  Navigate,
  useLocation,
} from "react-router-dom";
import { AuthProvider, useAuth } from "./features/identity/AuthContext";

import PublicLayout from "./layouts/PublicLayout";
import GuestLayout from "./layouts/GuestLayout";
import UserLayout from "./layouts/UserLayout";
import AdminLayout from "./layouts/AdminLayout";

import RoleRoute from "./components/RoleRoute";
import AssistantChat from "./components/help/AssistantChat";
import {
  canSeeApprovalPage,
  canSeeFinancePage,
  canSeeReviewRequestsPage,
} from "./utils/proposalAccess";
import {
  canAccessCustomers,
  canManageBusinessCalendar,
  isLeadPortal,
} from "./utils/leadAccess";
import RouteFallback from "./components/RouteFallback";
import { isOnStationFullManager } from "./utils/chargingFulfillment";
import { canAccessRefund } from "./utils/refundAccess";

const LoginPage = lazy(() => import("./pages/auth/login/LoginPage"));
const ForgotPasswordPage = lazy(() => import("./pages/auth/forgot-password/ForgotPasswordPage"));
const RegisterPage = lazy(() => import("./pages/auth/register/RegisterPage"));

const MapPage = lazy(() => import("./pages/user/MapPage"));
const MyProposalsPage = lazy(() => import("./pages/user/MyProposalsPage"));
const GuestProposalPage = lazy(
  () => import("./pages/public/GuestProposalPage"),
);
const EvReportGuestPage = lazy(
  () => import("./pages/public/nhu-cau-sac-xe/EvReportGuestPage"),
);
const ProfilePage = lazy(() => import("./pages/user/profile/ProfilePage"));
const HelpPage = lazy(() => import("./pages/public/HelpPage"));
const FileAccessPage = lazy(() => import("./pages/public/FileAccessPage"));

const AdminDashboard = lazy(
  () => import("./pages/admin/dashboard/AdminDashboard"),
);
const AdminUsersPage = lazy(() => import("./pages/admin/users/AdminUsersPage"));
const AdminLeadsPage = lazy(() => import("./pages/admin/leads/AdminLeadsPage"));
const AdminBusinessCalendarPage = lazy(
  () => import("./pages/admin/dashboard/AdminBusinessCalendarPage"),
);
const ReportEditorPage = lazy(
  () => import("./pages/admin/reports/ReportEditorPage"),
);
const AdminStationsPage = lazy(
  () => import("./pages/admin/stations/AdminStationsPage"),
);
const AdminProposalsPage = lazy(
  () => import("./pages/admin/proposals/AdminProposalsPage"),
);
const AdminProposalsDanhGiaQuyHoachPage = lazy(
  () =>
    import("./pages/admin/proposals/danh-gia-quy-hoach/AdminProposalsDanhGiaQuyHoachPage"),
);
const AdminProposalGradingDetailPage = lazy(
  () =>
    import("./pages/admin/proposals/danh-gia-quy-hoach/[id]/AdminProposalGradingDetailPage"),
);
const AdminProposalsReviewPage = lazy(
  () =>
    import("./pages/admin/proposals/yeu-cau-cham-diem-lai/AdminProposalsReviewPage"),
);
const AdminProposalReviewDetailPage = lazy(
  () =>
    import("./pages/admin/proposals/yeu-cau-cham-diem-lai/[id]/AdminProposalReviewDetailPage"),
);
const AdminProposalsDanhGiaLayoutPage = lazy(
  () =>
    import("./pages/admin/proposals/danh-gia-layout/AdminProposalsDanhGiaLayoutPage"),
);
const AdminProposalLayoutDetailPage = lazy(
  () =>
    import("./pages/admin/proposals/danh-gia-layout/[id]/AdminProposalLayoutDetailPage"),
);
const AdminProposalsLapToTrinhPage = lazy(
  () =>
    import("./pages/admin/proposals/lap-to-trinh/AdminProposalsLapToTrinhPage"),
);
const AdminProposalReportDetailPage = lazy(
  () =>
    import("./pages/admin/proposals/lap-to-trinh/[id]/AdminProposalReportDetailPage"),
);
const AdminProposalsDuyetBCDXPage = lazy(
  () =>
    import("./pages/admin/proposals/duyet-bcdx/AdminProposalsDuyetBCDXPage"),
);
const AdminProposalApprovalDetailPage = lazy(
  () =>
    import("./pages/admin/proposals/duyet-bcdx/[id]/AdminProposalApprovalDetailPage"),
);
const ProposalSignatureConfigPage = lazy(
  () =>
    import("./pages/admin/proposals/duyet-bcdx/[id]/cau-hinh-ky/ProposalSignatureConfigPage"),
);
const AdminProposalsTrinhKyPage = lazy(
  () => import("./pages/admin/proposals/trinh-ky/AdminProposalsTrinhKyPage"),
);
const AdminProposalSigningPage = lazy(
  () => import("./pages/admin/proposals/ky-bcdx-[id]/AdminProposalSigningPage"),
);
const AdminProposalSignDetailPage = lazy(
  () =>
    import("./pages/admin/proposals/trinh-ky/[id]/AdminProposalSignDetailPage"),
);
const AdminProposalDetailPage = lazy(
  () => import("./pages/admin/proposals/chi-tiet/AdminProposalDetailPage"),
);
const AdminProposalDetailEditPage = lazy(
  () => import("./pages/admin/proposals/sua-chi-tiet/AdminProposalDetailEditPage"),
);
const AdminProposalRequestUpdatePage = lazy(
  () =>
    import("./pages/admin/proposals/yeu-cau-cap-nhat-[id]/AdminProposalRequestUpdatePage"),
);
const AdminESignPage = lazy(
  () => import("./pages/admin/e-sign/AdminESignPage"),
);
const AdminEvReportsPage = lazy(
  () => import("./pages/admin/ev-reports/AdminEvReportsPage"),
);
const AdminCmsReportsPage = lazy(
  () => import("./pages/admin/cms-reports/AdminCmsReportsPage"),
);
const AdminRefundPage = lazy(() => import("./pages/admin/refund/AdminRefundPage"));
const AdminCustomExcelExportPage = lazy(
  () => import("./pages/admin/excel-export/AdminCustomExcelExportPage"),
);
const AdminFieldsPage = lazy(
  () => import("./pages/admin/fields/AdminFieldsPage"),
);
const AdminFormsPage = lazy(() => import("./pages/admin/forms/AdminFormsPage"));
const AdminFormBuilderPage = lazy(
  () => import("./pages/admin/forms/[id]-edit/AdminFormBuilderPage"),
);
const AdminViewsPage = lazy(() => import("./pages/admin/views/AdminViewsPage"));
const AdminViewBuilderPage = lazy(
  () => import("./pages/admin/views/[id]-edit/AdminViewBuilderPage"),
);
const AdminRecordFilesPage = lazy(
  () => import("./pages/admin/records/[id]-files/AdminRecordFilesPage"),
);
const AdminDataListsPage = lazy(
  () => import("./pages/admin/data-lists/AdminDataListsPage"),
);
const AdminMapConfigPage = lazy(
  () => import("./pages/admin/map-config/AdminMapConfigPage"),
);
const AdminRolesPage = lazy(() => import("./pages/admin/roles/AdminRolesPage"));
const AdminSessionsPage = lazy(() => import("./pages/admin/sessions/AdminSessionsPage"));
const AdminSecurityAuditPage = lazy(() => import("./pages/admin/security/AdminSecurityAuditPage"));
const AdminAuditLogPage = lazy(
  () => import("./pages/admin/dashboard/AdminAuditLogPage"),
);
const AdminHelpPage = lazy(() => import("./pages/admin/help/AdminHelpPage"));
const AdminDocumentsPage = lazy(
  () => import("./pages/admin/documents/AdminDocumentsPage"),
);
const AdminCrmPage = lazy(() => import("./pages/admin/leads/AdminCrmPage"));
const AdminChargingStationsPage = lazy(
  () =>
    import("./pages/admin/on-tram/thong-tin-chung/AdminChargingStationsPage"),
);
const AdminContractSetupPage = lazy(
  () => import("./pages/admin/on-tram/khoi-tao-hop-dong/AdminContractSetupPage"),
);
const AdminInfrastructurePage = lazy(
  () => import("./pages/admin/on-tram/xay-dung-ha-tang/AdminInfrastructurePage"),
);
const AdminPoleDeliveryPage = lazy(
  () => import("./pages/admin/on-tram/giao-tru/AdminPoleDeliveryPage"),
);
const AdminPoleInstallationPage = lazy(
  () => import("./pages/admin/on-tram/lap-tru/AdminPoleInstallationPage"),
);
const AdminAcceptancePage = lazy(
  () => import("./pages/admin/on-tram/nghiem-thu/AdminAcceptancePage"),
);
const AdminOnStationPage = lazy(
  () => import("./pages/admin/on-tram/on-tram/AdminOnStationPage"),
);
const AdminChargingStationDetailPage = lazy(
  () =>
    import("./pages/admin/on-tram/thong-tin-chung/[id]/AdminChargingStationDetailPage"),
);
const AdminChargingStationEditPage = lazy(
  () =>
    import("./pages/admin/on-tram/thong-tin-chung/[id]/edit/AdminChargingStationEditPage"),
);
const AdminComingSoonPage = lazy(
  () => import("./pages/admin/AdminComingSoonPage"),
);
const AdminWarehousePage = lazy(
  () => import("./pages/admin/kho/AdminWarehousePage"),
);
const AdminWarehouseStockDetailPage = lazy(
  () => import("./pages/admin/kho/ton-kho/AdminWarehouseStockDetailPage"),
);
const AdminFinancePage = lazy(
  () => import("./pages/admin/tai-chinh/AdminFinancePage"),
);

const SUPER_ONLY = ["SUPER_ADMIN"];
const ADMIN_AND_SALES = ["SUPER_ADMIN", "ADMIN", "SALES"];
const LEAD_ROLES = ["SUPER_ADMIN", "ADMIN", "SALES", "MKT"];
const USER_MANAGER_ROLES = ["SUPER_ADMIN", "ADMIN", "SALES", "NPP"];
const PROPOSAL_ROLES = ["SUPER_ADMIN", "ADMIN", "SALES", "CTV", "NPP"];
const PROPOSAL_INFO_ROLES = PROPOSAL_ROLES;
const PROPOSAL_REPORT_ROLES = ["SUPER_ADMIN", "ADMIN", "SALES", "NPP"];
const PROPOSAL_FILE_ROLES = PROPOSAL_INFO_ROLES;
const SIGNING_ROLES = ["SUPER_ADMIN", "ADMIN", "SALES", "CTV", "NPP"];
const ESIGN_ROLES = ["SUPER_ADMIN", "ADMIN", "SALES", "MKT", "CTV", "NPP"];
const PANEL_ROLES = ["SUPER_ADMIN", "ADMIN", "SALES", "MKT", "CTV", "NPP"];
const CHARGING_ROLES = ["SUPER_ADMIN", "ADMIN", "SALES", "CTV", "NPP"];
const HIDE_ASSISTANT_PATHS = ["/login", "/register", "/forgot-password", "/map"];

import "./App.css";

function GlobalAssistantChat() {
  const location = useLocation();
  if (
    HIDE_ASSISTANT_PATHS.some(
      (p) => location.pathname === p || location.pathname.startsWith(`${p}/`),
    )
  ) {
    return null;
  }
  return <AssistantChat variant="floating" />;
}

function CustomerAccessRoute({ children, access = canAccessCustomers }) {
  const { user, loading } = useAuth();
  if (loading) return <div>Đang tải...</div>;
  return access(user) ? children : <Navigate to="/map" replace />;
}

function AdminLanding() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen text-base-content">
        Đang tải...
      </div>
    );
  }
  if (user?.role === "MKT")
    return (
      <Navigate
        to={canAccessCustomers(user) ? "/admin/leads" : "/map"}
        replace
      />
    );
  if (user?.role === "CTV") return <Navigate to="/admin/proposals" replace />;
  if (user?.role === "NPP") return <Navigate to="/admin/e-sign" replace />;
  return <AdminDashboard />;
}

function AppRoutes() {
  const { user, loading } = useAuth();
  if (loading) return <RouteFallback />;
  if (isLeadPortal(user)) {
    return (
      <Routes>
        <Route path="/xem-tep/:id" element={<Suspense fallback={<RouteFallback />}><FileAccessPage /></Suspense>} />
        <Route element={<PublicLayout />}>
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        </Route>
        <Route element={<UserLayout />}>
          <Route path="/map" element={<MapPage />} />
          <Route
            path="/leads/*"
            element={<AdminLeadsPage basePath="/leads" />}
          />
        </Route>
        <Route path="*" element={<Navigate to="/map" replace />} />
      </Routes>
    );
  }

  return (
    <>
      <GlobalAssistantChat />
      <Routes>
        <Route path="/xem-tep/:id" element={<Suspense fallback={<RouteFallback />}><FileAccessPage /></Suspense>} />
        <Route element={<PublicLayout />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          {/* <Route path="/register" element={<RegisterPage />} /> */}
        </Route>

        <Route element={<GuestLayout />}>
          <Route path="/de-xuat" element={<GuestProposalPage />} />
          <Route path="/nhu-cau-sac-xe" element={<EvReportGuestPage />} />
        </Route>

        <Route element={<UserLayout />}>
          <Route path="/map" element={<MapPage />} />
          <Route path="/my-proposals" element={<MyProposalsPage />} />
          <Route path="/my-proposals/*" element={<MyProposalsPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/huong-dan" element={<HelpPage />} />
          <Route
            path="/leads/*"
            element={
              <CustomerAccessRoute>
                <AdminLeadsPage basePath="/leads" />
              </CustomerAccessRoute>
            }
          />
        </Route>

        <Route element={<AdminLayout />}>
          <Route
            path="/admin"
            element={
              <RoleRoute allowed={PANEL_ROLES}>
                <AdminLanding />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/leads"
            element={
              <CustomerAccessRoute>
                <AdminLeadsPage />
              </CustomerAccessRoute>
            }
          />
          <Route
            path="/admin/leads/*"
            element={
              <CustomerAccessRoute>
                <AdminLeadsPage />
              </CustomerAccessRoute>
            }
          />
          <Route
            path="/admin/business-calendar"
            element={
              <CustomerAccessRoute access={canManageBusinessCalendar}>
                <AdminBusinessCalendarPage />
              </CustomerAccessRoute>
            }
          />
          <Route
            path="/admin/reports"
            element={
              <RoleRoute allowed={LEAD_ROLES}>
                <ReportEditorPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/users"
            element={
              <RoleRoute allowed={USER_MANAGER_ROLES}>
                <AdminUsersPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/users/*"
            element={
              <RoleRoute allowed={USER_MANAGER_ROLES}>
                <AdminUsersPage />
              </RoleRoute>
            }
          />
          <Route path="/admin/stations" element={<AdminStationsPage />} />
          <Route path="/admin/stations/*" element={<AdminStationsPage />} />
          <Route
            path="/admin/proposals"
            element={
              <RoleRoute allowed={PROPOSAL_INFO_ROLES}>
                <AdminProposalsPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/chi-tiet/:id"
            element={
              <RoleRoute allowed={PROPOSAL_INFO_ROLES}>
                <AdminProposalDetailPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/sua-chi-tiet/:id"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminProposalDetailEditPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/yeu-cau-cap-nhat/:id"
            element={
              <RoleRoute allowed={PROPOSAL_INFO_ROLES}>
                <AdminProposalRequestUpdatePage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/danh-gia-quy-hoach/:id"
            element={
              <RoleRoute allowed={PROPOSAL_INFO_ROLES}>
                <AdminProposalGradingDetailPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/danh-gia-quy-hoach"
            element={
              <RoleRoute allowed={PROPOSAL_INFO_ROLES}>
                <AdminProposalsDanhGiaQuyHoachPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/yeu-cau-cham-diem-lai/:id"
            element={
              <RoleRoute
                allowed={ADMIN_AND_SALES}
                accessCheck={canSeeReviewRequestsPage}
              >
                <AdminProposalReviewDetailPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/yeu-cau-cham-diem-lai"
            element={
              <RoleRoute
                allowed={ADMIN_AND_SALES}
                accessCheck={canSeeReviewRequestsPage}
              >
                <AdminProposalsReviewPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/danh-gia-layout/:id"
            element={
              <RoleRoute allowed={PROPOSAL_ROLES}>
                <AdminProposalLayoutDetailPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/danh-gia-layout"
            element={
              <RoleRoute allowed={PROPOSAL_ROLES}>
                <AdminProposalsDanhGiaLayoutPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/lap-to-trinh/:id"
            element={
              <RoleRoute allowed={PROPOSAL_REPORT_ROLES}>
                <AdminProposalReportDetailPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/lap-to-trinh"
            element={
              <RoleRoute allowed={PROPOSAL_REPORT_ROLES}>
                <AdminProposalsLapToTrinhPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/duyet-bcdx"
            element={
              <RoleRoute
                allowed={ADMIN_AND_SALES}
                accessCheck={canSeeApprovalPage}
              >
                <AdminProposalsDuyetBCDXPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/duyet-bcdx/:id/cau-hinh-ky"
            element={
              <RoleRoute
                allowed={ADMIN_AND_SALES}
                accessCheck={canSeeApprovalPage}
              >
                <ProposalSignatureConfigPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/duyet-bcdx/:id"
            element={
              <RoleRoute
                allowed={ADMIN_AND_SALES}
                accessCheck={canSeeApprovalPage}
              >
                <AdminProposalApprovalDetailPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/trinh-ky"
            element={
              <RoleRoute allowed={SIGNING_ROLES}>
                <AdminProposalsTrinhKyPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/trinh-ky/:id"
            element={
              <RoleRoute allowed={SIGNING_ROLES}>
                <AdminProposalSignDetailPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/ky-bcdx"
            element={
              <RoleRoute allowed={SIGNING_ROLES}>
                <AdminProposalSigningPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/ky-bcdx/:id"
            element={
              <RoleRoute allowed={SIGNING_ROLES}>
                <AdminProposalSigningPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/proposals/*"
            element={
              <RoleRoute allowed={PROPOSAL_ROLES}>
                <AdminProposalsPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram"
            element={<Navigate to="/admin/on-tram/thong-tin-chung" replace />}
          />
          <Route
            path="/admin/on-tram/thong-tin-chung"
            element={
              <RoleRoute allowed={CHARGING_ROLES}>
                <AdminChargingStationsPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram/thong-tin-chung/:id/edit"
            element={
              <RoleRoute allowed={CHARGING_ROLES} accessCheck={isOnStationFullManager}>
                <AdminChargingStationEditPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram/thong-tin-chung/:id"
            element={
              <RoleRoute allowed={CHARGING_ROLES}>
                <AdminChargingStationDetailPage stage="thong-tin-chung" />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram/khoi-tao-hop-dong/:id"
            element={
              <RoleRoute allowed={CHARGING_ROLES}>
                <AdminChargingStationDetailPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram/xay-dung-ha-tang/:id"
            element={
              <RoleRoute allowed={CHARGING_ROLES}>
                <AdminChargingStationDetailPage stage="xay-dung-ha-tang" />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram/giao-tru/:id"
            element={
              <RoleRoute allowed={CHARGING_ROLES}>
                <AdminChargingStationDetailPage stage="giao-tru" />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram/lap-tru/:id"
            element={
              <RoleRoute allowed={CHARGING_ROLES}>
                <AdminChargingStationDetailPage stage="lap-tru" />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram/nghiem-thu/:id"
            element={
              <RoleRoute allowed={CHARGING_ROLES}>
                <AdminChargingStationDetailPage stage="nghiem-thu" />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram/on-tram/:id"
            element={
              <RoleRoute allowed={CHARGING_ROLES}>
                <AdminChargingStationDetailPage stage="on-tram" />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram/khoi-tao-hop-dong"
            element={
              <RoleRoute allowed={CHARGING_ROLES}>
                <AdminContractSetupPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram/xay-dung-ha-tang"
            element={
              <RoleRoute allowed={CHARGING_ROLES}>
                <AdminInfrastructurePage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram/giao-tru"
            element={
              <RoleRoute allowed={CHARGING_ROLES}>
                <AdminPoleDeliveryPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram/lap-tru"
            element={
              <RoleRoute allowed={CHARGING_ROLES}>
                <AdminPoleInstallationPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram/nghiem-thu"
            element={
              <RoleRoute allowed={CHARGING_ROLES}>
                <AdminAcceptancePage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/on-tram/on-tram"
            element={
              <RoleRoute allowed={CHARGING_ROLES}>
                <AdminOnStationPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/tai-chinh"
            element={
              <RoleRoute
                allowed={["SUPER_ADMIN", "ADMIN", "SALES"]}
                accessCheck={canSeeFinancePage}
              >
                <AdminFinancePage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/kho"
            element={
              <RoleRoute allowed={["SUPER_ADMIN", "ADMIN", "SALES"]}>
                <AdminWarehousePage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/kho/*"
            element={
              <RoleRoute allowed={["SUPER_ADMIN", "ADMIN", "SALES"]}>
                <AdminWarehousePage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/kho/ton-kho"
            element={
              <RoleRoute allowed={["SUPER_ADMIN", "ADMIN", "SALES"]}>
                <AdminWarehouseStockDetailPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/e-sign"
            element={
              <RoleRoute allowed={ESIGN_ROLES}>
                <AdminESignPage />
              </RoleRoute>
            }
          />
          <Route path="/admin/ev-reports" element={<AdminEvReportsPage />} />
          <Route
            path="/admin/cms-reports"
            element={
              <RoleRoute allowed={["SUPER_ADMIN", "ADMIN"]}>
                <AdminCmsReportsPage />
              </RoleRoute>
            }
          />
          <Route path="/admin/hoan-tien" element={<Navigate to="/admin/hoan-tien/cai-dat" replace />} />
          <Route path="/admin/hoan-tien/:section" element={
            <RoleRoute allowed={ADMIN_AND_SALES} accessCheck={canAccessRefund}>
              <AdminRefundPage />
            </RoleRoute>
          } />
          <Route path="/admin/ev-reports/*" element={<AdminEvReportsPage />} />
          <Route
            path="/admin/excel-export"
            element={
              <RoleRoute allowed={ADMIN_AND_SALES}>
                <AdminCustomExcelExportPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/fields"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminFieldsPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/forms"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminFormsPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/forms/:id/edit"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminFormBuilderPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/views"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminViewsPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/views/:id/edit"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminViewBuilderPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/:entity/:id/files"
            element={
              <RoleRoute allowed={PROPOSAL_FILE_ROLES}>
                <AdminRecordFilesPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/data-lists"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminDataListsPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/data-lists/:id"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminDataListsPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/map-config"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminMapConfigPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/roles"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminRolesPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/sessions"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminSessionsPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/security-audit"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminSecurityAuditPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/help"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminHelpPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/documents"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminDocumentsPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/crm"
            element={
              <RoleRoute allowed={SUPER_ONLY}>
                <AdminCrmPage />
              </RoleRoute>
            }
          />
          <Route
            path="/admin/audit-log"
            element={
              <RoleRoute allowed={ADMIN_AND_SALES}>
                <AdminAuditLogPage />
              </RoleRoute>
            }
          />
          <Route path="/admin/huong-dan" element={<HelpPage />} />
        </Route>

        <Route path="/" element={<Navigate to="/login" replace />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </>
  );
}

function App() {
  return (
    <AuthProvider>
      <Router>
        <AppRoutes />
      </Router>
    </AuthProvider>
  );
}

export default App;
