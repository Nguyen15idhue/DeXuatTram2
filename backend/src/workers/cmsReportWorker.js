const reports = require('../services/cmsReportService');

let lastHour = null;
let pending = false;
let finalizedDate = null;
let scheduledRun = null;
const tick = (now = new Date()) => {
  const hour = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', hourCycle: 'h23'
  }).format(now);
  const day = reports.dayKey(now);
  const previous = reports.yesterday(now);
  if (scheduledRun && scheduledRun.status !== 'RUNNING') {
    if (scheduledRun.rows.some((row) => row[0] === scheduledRun.finalizeDate)) {
      finalizedDate = scheduledRun.finalizeDate;
    }
    scheduledRun = null;
  }
  const slot = `${day}T${hour}`;
  if (lastHour !== slot) {
    lastHour = slot;
    pending = true;
  }
  if (!pending || reports.getStatus().run?.status === 'RUNNING') return;
  if (!reports.getConfig().configured) {
    console.warn('[CmsReportWorker] Bỏ lượt theo giờ: chưa cấu hình CMS/Google Sheet');
    pending = false;
    return;
  }
  try {
    const finalizeDate = finalizedDate === previous ? null : previous;
    scheduledRun = reports.startRun({
      from: previous, to: day, trigger: 'scheduled',
      summaryDates: finalizeDate ? [finalizeDate, day] : [day]
    });
    scheduledRun.finalizeDate = finalizeDate;
    pending = false;
  } catch (cause) {
    console.error('[CmsReportWorker] start:', cause.message);
  }
};
const start = () => {
  if (!reports.getConfig().configured) console.warn('[CmsReportWorker] Chưa đủ cấu hình; xem trang thống kê CMS');
  tick();
  const timer = setInterval(() => tick(), 30000);
  timer.unref();
};

module.exports = { start, tick };
