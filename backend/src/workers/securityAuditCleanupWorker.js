const pool = require('../utils/db');

async function cleanup(db = pool) {
  await db.query('DELETE FROM auth_security_events WHERE created_at<DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 90 DAY) ORDER BY created_at LIMIT 100');
}

function start() {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await cleanup();
    } catch (error) {
      console.error('[SecurityAuditCleanup] Không thể dọn nhật ký:', error.code || error.name);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(run, 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { cleanup, start };
