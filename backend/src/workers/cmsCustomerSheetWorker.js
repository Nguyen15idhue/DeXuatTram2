const customers = require('../services/cmsCustomerSheetService');
const { dayKey } = require('../modules/reports/services/cmsReportService');

let lastHour = null;
let pending = false;
const tick = (now = new Date()) => {
  const hour = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', hourCycle: 'h23'
  }).format(now);
  const slot = `${dayKey(now)}T${hour}`;
  if (lastHour !== slot) {
    lastHour = slot;
    pending = true;
  }
  if (!pending || customers.getStatus().run?.status === 'RUNNING') return;
  const config = customers.getConfig();
  if (!config.enabled) {
    pending = false;
    return;
  }
  if (!config.configured) {
    console.warn('[CmsCustomerSheetWorker] Bỏ lượt theo giờ:', config.message);
    pending = false;
    return;
  }
  try {
    customers.startRun({ trigger: 'scheduled' });
    pending = false;
  } catch (cause) {
    console.error('[CmsCustomerSheetWorker] start:', cause.message);
  }
};
const start = () => {
  tick();
  const timer = setInterval(tick, 30000);
  timer.unref();
};

module.exports = { start, tick };
