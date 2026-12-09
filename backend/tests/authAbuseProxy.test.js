const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');

test('isolated Nginx chain rejects forged headers and keeps auth ingress separate', {
  skip: process.env.RUN_AUTH_PROXY_INTEGRATION_TESTS !== '1', timeout: 60000,
}, async () => {
  const docker = args => {
    const result = spawnSync('docker', args, { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (result.status !== 0) throw new Error(`Docker fixture failed: ${result.stderr || result.error?.message}`);
    return result.stdout.trim();
  };
  docker(['image', 'inspect', 'nginx:alpine', '--format', '{{.Id}}']);
  const root = path.join(__dirname, '..', '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmt-auth-proxy-'));
  const suffix = randomBytes(6).toString('hex');
  const network = `tmt-auth-proxy-${suffix}`;
  const created = [];
  let networkCreated = false;
  const write = (name, content) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content, 'utf8');
    return file;
  };
  const mount = (source, target) => ['--mount', `type=bind,source=${source},target=${target},readonly`];
  const start = (role, extra) => {
    const name = `tmt-auth-${role}-${suffix}`;
    docker(['create', '--name', name, '--network', network, '--network-alias', role, ...extra, 'nginx:alpine']);
    created.push(name);
    docker(['start', name]);
    return name;
  };
  try {
    docker(['network', 'create', network]);
    networkCreated = true;
    const backend = write('backend.conf', `server {
      listen 3000;
      location / {
        default_type application/json;
        return 200 '{"ip":"$http_x_real_ip","xff":"$http_x_forwarded_for","proto":"$http_x_forwarded_proto"}';
      }
    }`);
    start('backend', mount(backend, '/etc/nginx/conf.d/default.conf'));
    const http = fs.readFileSync(path.join(root, 'docker', 'nginx', 'auth-edge-http.conf.example'), 'utf8');
    const credentials = fs.readFileSync(path.join(root, 'docker', 'nginx', 'auth-edge-location.conf.example'), 'utf8')
      .replace('http://127.0.0.1:8081', 'http://$frontend')
      .replace('X-Forwarded-Proto $scheme', 'X-Forwarded-Proto https');
    const edge = write('edge.conf', `${http}
      server {
        listen 80;
        resolver 127.0.0.11 valid=1s ipv6=off;
        set $frontend frontend:80;
        add_header X-Test-Edge-Client $remote_addr always;
        ${credentials}
        location / {
          proxy_pass http://$frontend;
          proxy_set_header Host $host;
          proxy_set_header X-Forwarded-For $remote_addr;
          proxy_set_header X-Forwarded-Proto https;
        }
      }`);
    const edgeName = start('edge', ['--publish', '127.0.0.1::80', ...mount(edge, '/etc/nginx/conf.d/default.conf')]);
    const edgeIp = docker(['inspect', edgeName, '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}']);
    const forwarded = write('forwarding.conf', fs.readFileSync(path.join(root, 'frontend', 'nginx-forwarding.conf'), 'utf8'));
    const front = start('frontend', [
      ...mount(path.join(root, 'frontend', 'nginx.conf'), '/etc/nginx/conf.d/default.conf'),
      ...mount(forwarded, '/etc/nginx/tmt-forwarding.conf'),
    ]);
    const base = `http://${docker(['port', edgeName, '80/tcp'])}`;
    const get = () => fetch(base + '/api/test', { headers: {
      'X-Forwarded-For': '198.51.100.99', 'X-Real-IP': '198.51.100.99', 'X-Forwarded-Proto': 'http',
    } });
    let response, body;
    for (let i = 0; i < 50; i++) {
      response = await get();
      if (response.ok) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(response.status, 200);
    body = await response.json();
    assert.equal(body.ip, edgeIp);
    assert.equal(body.proto, 'http');
    fs.writeFileSync(forwarded, fs.readFileSync(path.join(root, 'docker', 'nginx', 'trusted-host-forwarding.conf.example'), 'utf8')
      .replaceAll('192.0.2.1', edgeIp), 'utf8');
    docker(['exec', front, 'nginx', '-t']);
    docker(['exec', front, 'nginx', '-s', 'reload']);
    for (let i = 0; i < 50; i++) {
      response = await get();
      body = await response.json();
      if (body.proto === 'https') break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(body.proto, 'https');
    assert.equal(body.ip, response.headers.get('X-Test-Edge-Client'));
    assert.notEqual(body.ip, '198.51.100.99');
    const large = await fetch(base + '/api/auth/SESSION/LOGIN/', { method: 'POST', body: 'x'.repeat(17000) });
    assert.equal(large.status, 413);
    const business = await fetch(base + '/api/admin/help/videos', { method: 'POST', body: 'x'.repeat(17000) });
    assert.equal(business.status, 200);
    const burst = await Promise.all(Array.from({ length: 40 }, () => fetch(base + '/api/auth/login', { method: 'POST', body: '{}' })));
    assert.ok(burst.some(item => item.status === 429));
    assert.equal((await fetch(base + '/api/auth/session/logout', { method: 'POST', body: '{}' })).status, 200);
  } finally {
    for (const name of created.reverse()) docker(['rm', '-f', name]);
    if (networkCreated) docker(['network', 'rm', network]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
