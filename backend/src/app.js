require("dotenv").config();
if (!process.env.TZ) process.env.TZ = "Asia/Ho_Chi_Minh";
const {
  isLocalSessionEnabled,
} = require("./modules/identity/sessions/localSessionConfig");
const {
  validateSessionConfig,
} = require("./modules/identity/sessions/sessionConfig");
const sessionConfig = validateSessionConfig();
require("./modules/identity/credentials/emailOtpConfig").getEmailOtpConfig();
const recoveryConfig =
  require("./modules/identity/credentials/passwordRecoveryConfig").getPasswordRecoveryConfig();
const abuse = require("./modules/identity/security/authAbuseService");
const abuseConfig = abuse.config();
const abuseHttp = require("./modules/identity/security/authAbuse.middleware");
const localSessionConfig = isLocalSessionEnabled() ? sessionConfig : null;
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const compression = require("compression");
const ttlCache = require("./utils/ttlCache");
const { authLimiter, adminLimiter } = require("./middlewares/rateLimits");
const swaggerUi = require("swagger-ui-express");
const testRoutes = require("./routes/test");
const authRoutes = require("./modules/identity/authentication/auth.routes");
const stationsRoutes = require("./modules/stations/routes/stations");
const proposalsRoutes = require("./modules/proposals/routes/proposals");
const adminProposalsRoutes = require("./modules/proposals/routes/adminProposals");
const proposalRequestsRoutes = require("./modules/proposals/routes/proposalRequests");
const proposalGradingRoutes = require("./modules/proposals/routes/proposalGrading");
const proposalReviewRoutes = require("./modules/proposals/routes/proposalReviews");
const proposalDesignRoutes = require("./modules/proposals/routes/proposalDesigns");
const proposalReportRoutes = require("./modules/proposals/routes/proposalReports");
const proposalApprovalRoutes = require("./modules/proposals/routes/proposalApprovals");
const proposalSignatureRoutes = require("./modules/proposals/routes/proposalSignatures");
const chargingStationRoutes = require("./modules/charging-stations/routes/chargingStations");
const supplierRoutes = require("./modules/warehouse/routes/suppliers");
const chargingStationCareRoutes = require("./modules/charging-stations/routes/chargingStationCare");
const chargingFinanceRoutes = require("./modules/charging-stations/routes/chargingFinance");
const warehouseRoutes = require("./modules/warehouse/routes/warehouse");
const myProposalsRoutes = require("./modules/proposals/routes/myProposals");
const adminUsersRoutes = require("./modules/identity/accounts/adminUsers.routes");
const adminLeadsRoutes = require("./modules/leads/routes/adminLeads");
const adminReportsRoutes = require("./modules/reports/routes/adminReports");
const excelRoutes = require("./modules/dynamic-data/routes/excel");
const customExcelExportRoutes = require("./modules/dynamic-data/routes/customExcelExport");
const mapUtilsRoutes = require("./modules/maps/routes/mapUtils");
const dashboardRoutes = require("./modules/reports/routes/dashboard");
const fieldDefinitionsRoutes = require("./modules/dynamic-data/routes/fieldDefinitions");
const formsRoutes = require("./modules/dynamic-data/routes/forms");
const formFieldsRoutes = require("./modules/dynamic-data/routes/formFields");
const viewsRoutes = require("./modules/dynamic-data/routes/views");
const viewFieldsRoutes = require("./modules/dynamic-data/routes/viewFields");
const dynamicEngineRoutes = require("./modules/dynamic-data/routes/dynamicEngine");
const filesRoutes = require("./routes/files");
const dataListsRoutes = require("./modules/dynamic-data/routes/dataLists");
const dataListsPublicRoutes = require("./modules/dynamic-data/routes/dataListsPublic");
const formulasRoutes = require("./modules/dynamic-data/routes/formulas");
const mapConfigsRoutes = require("./modules/maps/routes/mapConfigs");
const tilesRoutes = require("./modules/maps/routes/tiles");
const notificationsRoutes = require("./modules/notifications/routes/notifications");
const geocodeRoutes = require("./modules/maps/routes/geocode");
const adminGeocodeConfigRoutes = require("./modules/maps/routes/adminGeocodeConfig");
const proposalActivityRoutes = require("./modules/proposals/routes/proposalActivity");
const lifecycleConfigRoutes = require("./modules/proposals/routes/lifecycleConfig");
const helpPublicRoutes = require("./modules/help-assistant/routes/helpPublic");
const adminHelpRoutes = require("./modules/help-assistant/routes/adminHelp");
const adminAssistantRoutes = require("./modules/help-assistant/routes/adminAssistant");
const adminDocumentsRoutes = require("./modules/documents/routes/adminDocuments");
const adminHelpVideosRoutes = require("./modules/help-assistant/routes/adminHelpVideos");
const adminHelpImagesRoutes = require("./modules/help-assistant/routes/adminHelpImages");
const assistantRoutes = require("./modules/help-assistant/routes/assistant");
const crmPartnerRoutes = require("./modules/crm/routes/crmPartner");
const crmConfigRoutes = require("./modules/crm/routes/crmConfig");
const { crmWebhookLimiter } = require("./middlewares/rateLimits");
const evReportsRoutes = require("./modules/reports/routes/evReports");
const proposalSheetSyncRoutes = require("./modules/proposals/routes/proposalSheetSync");
const onStationSheetSyncRoutes = require("./modules/charging-stations/routes/onStationSheetSync");
const signaturesRoutes = require("./modules/documents/routes/signatures");
const proposalLifecycleWorker = require("./modules/proposals/workers/proposalLifecycleWorker");
const importWorker = require("./modules/dynamic-data/workers/importWorker");
const evReportSheetSyncWorker = require("./modules/reports/workers/evReportSheetSyncWorker");
const proposalSheetSyncWorker = require("./modules/proposals/workers/proposalSheetSyncWorker");
const onStationSheetSyncWorker = require("./modules/charging-stations/workers/onStationSheetSyncWorker");
const crmInboundPollingWorker = require("./modules/crm/workers/crmInboundPollingWorker");
const crmOutboundWorker = require("./modules/crm/workers/crmOutboundWorker");
const crmFullSyncWorker = require("./modules/crm/workers/crmFullSyncWorker");
const app = express();
app.set("trust proxy", abuseConfig ? abuseConfig.trustProxy : 1);
const PORT = process.env.PORT || 3000;

// 1. Helmet — Security Headers
app.use(helmet());

// 2. CORS
const corsOrigins = process.env.CORS_ORIGINS
  ? process.env.CORS_ORIGINS.split(",")
  : ["http://localhost:5173", "http://localhost:3000"];

app.use(
  cors({
    origin: corsOrigins,
    credentials: true,
  }),
);

app.use("/api/auth", abuseHttp.ingress);

// 3. Body parser với size limit — Chống payload attacks
// Import Excel confirm gửi cả mảng rows (500 dòng ~ MB) nên nâng lên 50mb;
// nginx (client_max_body_size 210m) vẫn là lớp chặn ngoài.
app.use(
  express.json({
    limit: "50mb",
    verify: (req, res, buf) => {
      req.rawBody = buf.toString("utf8");
    },
  }),
);
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

// Body parse errors return JSON instead of the default Express HTML page.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (
    err &&
    err.status === 400 &&
    (err.type === "entity.parse.failed" ||
      (err instanceof SyntaxError && "body" in err))
  ) {
    return res
      .status(400)
      .json({ success: false, message: "Body JSON không hợp lệ" });
  }
  next(err);
});

// 3b. Nén response (giảm mạnh payload lớn như data list)
app.use(compression());

// 3c. Xoá cache cấu hình khi có thao tác ghi (admin sửa field/form/view/data list)
app.use((req, res, next) => {
  if (req.method !== "GET") {
    if (/^\/api\/(field-definitions|forms|views)/.test(req.path)) {
      ttlCache.delPrefix("fielddefs:");
      ttlCache.delPrefix("formcfg:");
      ttlCache.delPrefix("viewcfg:");
    }
    if (/^\/api\/admin\/data-lists/.test(req.path)) {
      ttlCache.delPrefix("datalist:");
    }
  }
  next();
});

// 4. Rate Limiters (xem middlewares/rateLimits.js)

// Swagger UI
if (process.env.ENABLE_SWAGGER !== "false") {
  const swaggerSpec = require("./config/swagger");
  app.use(
    "/api-docs",
    swaggerUi.serve,
    swaggerUi.setup(swaggerSpec, {
      customCss: ".swagger-ui .topbar { display: none }",
      customSiteTitle: "TMT-EGREEN API Docs",
    }),
  );

  app.get("/api-docs.json", (req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.send(swaggerSpec);
  });
}

// Routes
app.use(require("./middlewares/auth").restrictLeadPortal);
app.use("/api", testRoutes);
app.use(
  "/api/admin/security-audit",
  adminLimiter,
  require("./modules/identity/security/securityAudit.routes"),
);
if (sessionConfig) {
  const {
    createSessionRoutes,
  } = require("./modules/identity/sessions/session.routes");
  app.use(
    "/api/auth/session",
    createSessionRoutes({ ...sessionConfig, enforcePasswordPolicy: true }),
  );
  app.use(
    "/api/admin/auth-sessions",
    adminLimiter,
    require("./modules/identity/sessions/sessionAdmin.routes"),
  );
  if (
    require("./modules/identity/credentials/emailOtpConfig").isEmailOtpEnabled()
  ) {
    app.use(
      "/api/auth/trusted-browsers",
      adminLimiter,
      require("./modules/identity/trusted-browsers/trustedBrowser.routes"),
    );
  }
}
if (localSessionConfig) {
  app.post(["/api/auth/login", "/api/auth/register"], (req, res) =>
    res
      .status(403)
      .json({
        success: false,
        code: "LEGACY_AUTH_DISABLED",
        message: "Dùng API phiên thử nghiệm",
      }),
  );
}
app.use(
  "/api/auth",
  (req, res, next) => {
    if (
      abuseConfig?.mode === "enforce" &&
      /^\/(login|register)\/?$/i.test(req.path)
    )
      return next();
    return authLimiter(req, res, next);
  },
  authRoutes,
);
app.use("/api/stations", stationsRoutes);
app.use("/api/proposals", proposalsRoutes);
app.use("/api/ev-reports", evReportsRoutes);
app.use("/api/admin/signatures", adminLimiter, signaturesRoutes);
app.use("/api/admin/proposals", adminLimiter, adminProposalsRoutes);
app.use(
  "/api/admin/historical-on-import",
  adminLimiter,
  require("./modules/dynamic-data/routes/historicalOnImport"),
);
app.use(
  "/api/admin/proposal-sheet-sync",
  adminLimiter,
  proposalSheetSyncRoutes,
);
app.use(
  "/api/admin/on-station-sheet-sync",
  adminLimiter,
  onStationSheetSyncRoutes,
);
app.use(
  "/api/admin/cms-reports",
  adminLimiter,
  require("./modules/reports/routes/cmsReports"),
);
app.use(
  "/api/admin/refund-policies",
  adminLimiter,
  require("./modules/refunds/routes/refundPolicies"),
);
app.use("/api/admin/proposal-requests", adminLimiter, proposalRequestsRoutes);
app.use("/api/admin/proposal-grading", adminLimiter, proposalGradingRoutes);
app.use("/api/admin/proposal-reviews", adminLimiter, proposalReviewRoutes);
app.use("/api/admin/proposal-layouts", adminLimiter, proposalDesignRoutes);
app.use("/api/admin/proposal-reports", adminLimiter, proposalReportRoutes);
app.use("/api/admin/proposal-approvals", adminLimiter, proposalApprovalRoutes);
app.use(
  "/api/admin/proposal-signatures",
  adminLimiter,
  proposalSignatureRoutes,
);
app.use(
  "/api/admin/charging-stations",
  adminLimiter,
  require("./modules/charging-stations/routes/chargingStationShipping"),
);
app.use(
  "/api/admin/charging-stations",
  require("./modules/charging-stations/routes/chargingStationDeployments"),
);
app.use("/api/admin/charging-stations", chargingStationRoutes);
app.use("/api/admin/suppliers", adminLimiter, supplierRoutes);
app.use("/api/admin/charging-stations", chargingStationCareRoutes);
app.use("/api/admin/charging-finance", adminLimiter, chargingFinanceRoutes);
app.use("/api/admin/warehouse", adminLimiter, warehouseRoutes);
app.use(
  "/api/admin/shipping-carriers",
  adminLimiter,
  require("./modules/warehouse/routes/shippingCarriers"),
);
app.use("/api/my-proposals", myProposalsRoutes);
app.use("/api/admin/users", adminLimiter, adminUsersRoutes);
app.use("/api/admin/leads", adminLimiter, adminLeadsRoutes);
app.use(
  "/api/admin/business-calendar",
  adminLimiter,
  require("./modules/platform/routes/businessCalendar"),
);
app.use("/api/admin/reports", adminLimiter, adminReportsRoutes);
app.use("/api/admin/excel/custom", adminLimiter, customExcelExportRoutes);
app.use("/api/admin/excel", adminLimiter, excelRoutes);
app.use("/api/admin/dashboard", adminLimiter, dashboardRoutes);
app.use("/api/map", mapUtilsRoutes);
app.use("/api/field-definitions", fieldDefinitionsRoutes);
app.use("/api/forms", formsRoutes);
app.use("/api/forms", formFieldsRoutes);
app.use("/api/views", viewsRoutes);
app.use("/api/views", viewFieldsRoutes);
app.use("/api/dynamic", dynamicEngineRoutes);
app.use("/api/files", filesRoutes);
app.use("/api/admin/data-lists", adminLimiter, dataListsRoutes);
app.use("/api/data-lists", dataListsPublicRoutes);
app.use("/api/formulas", formulasRoutes);
app.use("/api/map-configs", mapConfigsRoutes);
app.use("/api/notifications", notificationsRoutes);
app.use("/api/geocode", geocodeRoutes);
app.use("/api/admin/geocode-config", adminLimiter, adminGeocodeConfigRoutes);
app.use("/api/admin/proposal-logs", adminLimiter, proposalActivityRoutes);
app.use("/api/admin/lifecycle-config", adminLimiter, lifecycleConfigRoutes);
app.use("/api/help", helpPublicRoutes);
app.use("/api/admin/help", adminLimiter, adminHelpRoutes);
app.use("/api/admin/help/videos", adminLimiter, adminHelpVideosRoutes);
app.use("/api/admin/help/images", adminLimiter, adminHelpImagesRoutes);
app.use("/api/admin/assistant", adminLimiter, adminAssistantRoutes);
app.use("/api/admin/documents", adminLimiter, adminDocumentsRoutes);
app.use("/api/assistant", assistantRoutes);
app.use("/api/v1/partner", crmWebhookLimiter, crmPartnerRoutes);
app.use("/api/admin/crm", adminLimiter, crmConfigRoutes);
app.use("/tiles", tilesRoutes);

// Health check
app.get("/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// Start server
async function startServer() {
  await abuse.initialize();
  await require("./modules/identity/credentials/emailOtpConfig").initializeEmailOtpPolicy();
  await require("./modules/identity/credentials/passwordRecoveryConfig").validateRecoverySchema();
  if (sessionConfig && !localSessionConfig) {
    await require("./modules/identity/sessions/legacyTransition").initializeSessionPolicy();
  }
  app.listen(PORT, localSessionConfig ? "127.0.0.1" : "0.0.0.0", () => {
    if (sessionConfig) require("./workers/authSessionCleanupWorker").start();
    if (abuseConfig) require("./workers/authAbuseCleanupWorker").start();
    if (recoveryConfig) require("./workers/passwordRecoveryWorker").start();
    if (!sessionConfig && !recoveryConfig)
      require("./workers/securityAuditCleanupWorker").start();
    if (localSessionConfig) {
      console.log(`Auth local test server running on port ${PORT}`);
      return;
    }
    require("./platform/redis/client")
      .startRedis()
      .catch(() => {
        console.error(
          "[Redis] Không thể khởi tạo; kiểm tra cấu hình và kết nối",
        );
      });
    require("./modules/proposals/workers/proposalDocumentRecoveryWorker")
      .start()
      .catch((error) => {
        console.error("[ProposalRecoveryWorker] start error:", error);
      });
    require("./modules/proposals/workers/proposalReportConversionWorker")
      .start()
      .catch((error) => {
        console.error("[ReportConversionWorker] start error:", error);
      });
    console.log(`Server running on port ${PORT}`);
    console.log(`Swagger UI: http://localhost:${PORT}/api-docs`);
    require("./modules/leads/workers/leadConsultationWorker")
      .start()
      .catch((error) => {
        console.error("[LeadConsultationWorker] start error:", error);
      });
    proposalLifecycleWorker.start().catch((err) => {
      console.error("[LifecycleWorker] start error:", err.message);
    });
    importWorker.start().catch((err) => {
      console.error("[ImportWorker] start error:", err.message);
    });
    evReportSheetSyncWorker.start().catch((err) => {
      console.error("[EvReportSheetSyncWorker] start error:", err.message);
    });
    proposalSheetSyncWorker.start().catch((err) => {
      console.error("[ProposalSheetSyncWorker] start error:", err.message);
    });
    require("./modules/leads/services/leadSheetSyncService").start();
    onStationSheetSyncWorker.start().catch((err) => {
      console.error("[OnStationSheetSyncWorker] start error:", err.message);
    });
    require("./modules/reports/workers/cmsReportWorker").start();
    require("./workers/cmsVehicleSheetWorker").start();
    require("./workers/cmsCustomerSheetWorker").start();
    require("./workers/cmsStationSheetWorker").start();
    require("./workers/cmsAreaSheetWorker").start();
    crmInboundPollingWorker.start().catch((err) => {
      console.error("[CrmInboundPollingWorker] start error:", err.message);
    });
    crmOutboundWorker.start().catch((err) => {
      console.error("[CrmOutboundWorker] start error:", err.message);
    });
    crmFullSyncWorker.start().catch((err) => {
      console.error("[CrmFullSyncWorker] start error:", err.message);
    });
    // Cleanup old webhook logs (120 days) daily at 02:00
    const runCrmLogCleanup = async () => {
      try {
        const crmWebhookLogService = require("./modules/crm/services/crmWebhookLogService");
        await crmWebhookLogService.cleanupOld(120);
      } catch (e) {
        /* silent */
      }
    };
    setInterval(runCrmLogCleanup, 24 * 60 * 60 * 1000);
    setTimeout(runCrmLogCleanup, 60 * 1000);
  });
}
startServer().catch((error) => {
  console.error(
    "[AuthSession] Không thể khởi động; kiểm tra migration và cấu hình:",
    error.code || error.message,
  );
  process.exit(1);
});

const fileService = require("./services/fileService");
const formulaService = require("./modules/dynamic-data/services/formulaService");
const importJobService = require("./modules/dynamic-data/services/importJobService");
const runOrphanCleanup = async () => {
  try {
    const ttl = Number(process.env.ORPHAN_FILE_TTL_HOURS) || 24;
    const result = await fileService.cleanupOrphanGuestFiles(ttl);
    if (result.deleted > 0)
      console.log(`Orphan guest files cleaned: ${result.deleted}`);
  } catch (err) {
    console.error("Orphan cleanup error:", err.message);
  }
};
if (!localSessionConfig) {
  runOrphanCleanup();
  setInterval(runOrphanCleanup, 24 * 60 * 60 * 1000);
}

const runSequenceReconcile = async () => {
  try {
    const result = await formulaService.reconcileSequences();
    if (result.prefixes > 0)
      console.log(`Sequences reconciled: ${result.prefixes} prefixes`);
  } catch (err) {
    console.error("Sequence reconcile error:", err.message);
  }
};
if (!localSessionConfig) runSequenceReconcile();

const runImportJobCleanup = async () => {
  try {
    const result = await importJobService.cleanupOld();
    if (result.deleted > 0)
      console.log(`Old import jobs cleaned: ${result.deleted}`);
  } catch (err) {
    console.error("Import job cleanup error:", err.message);
  }
};
if (!localSessionConfig) {
  runImportJobCleanup();
  setInterval(runImportJobCleanup, 24 * 60 * 60 * 1000);
}

// Nothing, just making a commit to mark a backup point for the current codebase before making further changes.

module.exports = app;
