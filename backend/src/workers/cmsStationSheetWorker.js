const stations = require('../services/cmsStationSheetService');

let lastDay = null;
const tick = (now = new Date()) => {
  const hourMinute = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(now);
  const reports = require('../modules/reports/services/cmsReportService');
  const d = reports.dayKey(now);
  if (hourMinute !== '06:00' || lastDay === d) return;
  lastDay = d;
  const config = stations.getConfig();
  if (!config.enabled) return;
  if (!config.configured) {
    console.warn('[CmsStationSheetWorker] Bỏ lượt 06:00:', config.message);
    return;
  }
  try {
    stations.startRun({ trigger: 'scheduled' });
  } catch (cause) {
    console.error('[CmsStationSheetWorker] start:', cause.message);
  }
};
const start = () => {
  const config = stations.getConfig();
  if (!config.configured) console.warn('[CmsStationSheetWorker] Chưa đủ cấu hình; xem trang thống kê CMS');
  tick();
  const timer = setInterval(() => tick(), 30000);
  timer.unref();
};
module.exports = { start, tick };
