const sessions = require('../modules/identity/sessionService');
const passwordChanges = require('../modules/identity/passwordChangeService');

function start() {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await sessions.deleteExpiredSessions(100);
      await passwordChanges.deleteExpiredChallenges(100);
    } catch (error) {
      console.error('[AuthSessionCleanup] Không thể dọn phiên:', error.code || error.name);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(run, 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { start };
