const sessions = require('../modules/identity/sessions/sessionService');
const passwordChanges = require('../modules/identity/credentials/passwordChangeService');

function start() {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await sessions.deleteExpiredSessions(100);
      await passwordChanges.deleteExpiredChallenges(100);
      const devices = require('../modules/identity/devices/deviceService');
      await devices.deleteExpiredLoginChallenges(100);
      await devices.deleteOldRevokedDevices(100);
      if (require('../modules/identity/credentials/emailOtpConfig').isEmailOtpEnabled()) {
        const pool = require('../utils/db');
        await pool.query('DELETE FROM auth_login_challenges WHERE expires_at<DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 30 MINUTE) ORDER BY expires_at LIMIT 100');
        await pool.query('DELETE FROM auth_otp_buckets WHERE bucket_start<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 2 DAY) ORDER BY bucket_start LIMIT 100');
        await pool.query('DELETE FROM auth_browser_trust WHERE expires_at<DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 30 DAY) ORDER BY expires_at LIMIT 100');
        await pool.query(`DELETE FROM auth_browser_keys WHERE created_at<DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 60 DAY)
          AND NOT EXISTS(SELECT 1 FROM auth_browser_trust WHERE browser_key_id=auth_browser_keys.id)
          AND NOT EXISTS(SELECT 1 FROM auth_sessions WHERE browser_key_id=auth_browser_keys.id) LIMIT 100`);
      }
      const pool = require('../utils/db');
      await pool.query('DELETE FROM auth_security_events WHERE created_at<DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 90 DAY) ORDER BY created_at LIMIT 100');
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
