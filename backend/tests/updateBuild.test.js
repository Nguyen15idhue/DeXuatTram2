const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const bash = process.platform === 'win32'
  ? path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe')
  : 'bash';
const hasBash = spawnSync(bash, ['--version']).status === 0;

function runUpdate(flag) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'session-update-build-'));
  try {
    const bin = path.join(directory, 'bin');
    fs.mkdirSync(bin);
    fs.copyFileSync(path.resolve(__dirname, '../../update.sh'), path.join(directory, 'update.sh'));
    fs.writeFileSync(path.join(bin, 'docker'), `#!/usr/bin/env bash
case "$*" in
  *"config --environment")
    printf '%s\\n' "JWT_SECRET=fixture-not-for-output"
    if [ "$TEST_SESSION_FLAG" != absent ]; then
      printf 'AUTH_SESSION_ENABLED=%s\\n' "$TEST_SESSION_FLAG"
    fi ;;
  *"config --images") printf '%s\\n' test-frontend test-backend ;;
  build*) printf '%s\\n' "$*" >> "$TEST_DOCKER_LOG" ;;
  *"up -d") ;;
  *) echo "Unexpected Docker invocation" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
    const log = path.join(directory, 'build.log');
    const result = spawnSync(bash, ['update.sh'], {
      cwd: directory,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        TEST_SESSION_FLAG: flag,
        TEST_DOCKER_LOG: log.replaceAll('\\', '/'),
        RUN_EXTRAS: '0',
      },
    });
    assert.doesNotMatch(result.stdout + result.stderr, /fixture-not-for-output/);
    return { ...result, commands: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

for (const flag of ['true', 'false', 'absent']) {
  test(`update builds frontend with session flag ${flag}`, { skip: !hasBash }, () => {
    const result = runUpdate(flag);
    assert.equal(result.status, 0, result.stderr);
    const commands = result.commands.trim().split('\n');
    assert.match(commands[0], new RegExp(`--build-arg VITE_AUTH_SESSION_ENABLED=${flag === 'true'}`));
    assert.doesNotMatch(commands[1], /VITE_AUTH_SESSION_ENABLED/);
  });
}

test('update rejects invalid session flags before building', { skip: !hasBash }, () => {
  const result = runUpdate('invalid');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /AUTH_SESSION_ENABLED/);
  assert.equal(result.commands, '');
});
