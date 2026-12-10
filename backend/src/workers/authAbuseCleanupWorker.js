const abuse = require('../modules/identity/security/authAbuseService');

function start() {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await abuse.maintain(); }
    catch (error) { console.error('[AuthAbuse] CLEANUP_FAILED', error.code || error.name); }
    finally { running = false; }
  };
  run();
  const timer = setInterval(run, 60000);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { start };
