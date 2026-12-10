const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const { canReadHelpImage, isImageUrl, referencesImage } = require('../src/modules/help-assistant/services/helpImageService');

test('only exact image nodes and canonical local image URLs match', () => {
  assert.equal(isImageUrl('/api/files/8/image', 8), true);
  assert.equal(isImageUrl('https://other.invalid/api/files/8/image', 8), false);
  assert.equal(isImageUrl('/api/files/80/image', 8), false);
  assert.equal(referencesImage({ type: 'doc', content: [{ type: 'image', attrs: { src: '/api/files/8/image' } }] }, 8), true);
  assert.equal(referencesImage({ type: 'doc', content: [{ type: 'text', text: '/api/files/8/image' }] }, 8), false);
});

test('help image access requires dedicated image, published article reference and role', async () => {
  const original = pool.query;
  const file = { id: 8, storage_key: 'help-images/test.png', mime_type: 'image/png' };
  let articles = [{ roles: '["SALES"]', content_json: JSON.stringify({ type: 'doc', content: [{ type: 'image', attrs: { src: '/api/files/8/image' } }] }), images: '[]' }];
  pool.query = async sql => {
    assert.match(sql, /status = 'published'/);
    return [articles];
  };
  try {
    assert.equal(await canReadHelpImage(file, 'SALES'), true);
    assert.equal(await canReadHelpImage(file, null), false);
    assert.equal(await canReadHelpImage({ ...file, storage_key: 'general/test.png' }, 'SALES'), false);
    assert.equal(await canReadHelpImage({ ...file, mime_type: 'application/pdf' }, 'SALES'), false);
    articles = [{ roles: '["guest"]', content_json: null, images: '["/api/files/8/image"]' }];
    assert.equal(await canReadHelpImage(file, null), true);
    assert.equal(await canReadHelpImage(file, 'SALES'), false);
    articles = [];
    assert.equal(await canReadHelpImage(file, 'SALES'), false);
  } finally {
    pool.query = original;
  }
});
