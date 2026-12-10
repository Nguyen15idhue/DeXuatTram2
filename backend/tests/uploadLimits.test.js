const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const multer = require('multer');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'upload-limit-test-secret';
const pool = require('../src/utils/db');
const controller = require('../src/controllers/fileController');
const excel = require('../src/modules/dynamic-data/services/excelService');
const { MAX_UPLOAD_BYTES } = require('../src/utils/uploadLimits');

test('authenticated upload and Excel accept 20MB exactly; guest limit remains 5MB', async t => {
  t.mock.method(pool, 'query', async () => [[{ id: 1, role: 'SUPER_ADMIN', status: 'ACTIVE', token_version: 0 }]]);
  t.mock.method(controller, 'upload', (req, res) => res.status(201).json({ size: req.file.size }));
  t.mock.method(controller, 'guestUpload', (req, res) => res.status(201).json({ size: req.file.size }));
  const originalDiskStorage = multer.diskStorage;
  multer.diskStorage = () => multer.memoryStorage();
  let router;
  try { router = require('../src/routes/files'); }
  finally { multer.diskStorage = originalDiskStorage; }
  const app = express();
  app.use('/files', router);
  app.post('/excel', excel.uploadMiddleware, (req, res) => res.json({ size: req.file.size }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  t.after(() => pool.end());
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = jwt.sign({ id: 1 }, process.env.JWT_SECRET);
  const send = async (path, size, auth = true) => {
    const data = new FormData();
    data.append('file', new Blob([Buffer.alloc(size)], { type: 'application/pdf' }), 'test.pdf');
    return fetch(base + path, { method: 'POST', headers: auth ? { Authorization: `Bearer ${token}` } : {}, body: data });
  };
  for (const path of ['/files/upload', '/excel']) {
    for (const size of [10 * 1024 * 1024 + 1, MAX_UPLOAD_BYTES]) {
      const response = await send(path, size);
      assert.equal(response.status, path === '/excel' ? 200 : 201);
      assert.equal((await response.json()).size, size);
    }
    const rejected = await send(path, MAX_UPLOAD_BYTES + 1);
    assert.equal(rejected.status, 400);
    assert.match((await rejected.json()).message, /dung lượng|20MB/);
  }
  const guest = await send('/files/guest-upload', 5 * 1024 * 1024 + 1, false);
  assert.equal(guest.status, 400);
});
