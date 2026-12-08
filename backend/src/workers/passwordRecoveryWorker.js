const recovery = require('../modules/identity/passwordRecoveryService');

function start() {
  let running = false;
  let lastCleanup = 0;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      if (Date.now() - lastCleanup >= 60000) {
        await recovery.maintain();
        lastCleanup = Date.now();
      }
      for (let i = 0; i < 5; i++) {
        if (!(await recovery.processOne())) break;
      }
    } catch (error) {
      console.error('[PasswordRecoveryWorker] QUEUE_ERROR', error.code || error.name);
    } finally { running = false; }
  };
  run();
  const timer = setInterval(run, 3000);
  timer.unref();
}

module.exports = { start };
