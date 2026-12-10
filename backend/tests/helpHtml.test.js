const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const { sanitizeHelpHtml } = require('../src/modules/help-assistant/services/helpHtml');
const helpService = require('../src/modules/help-assistant/services/helpService');

test('help HTML retains supported formatting and trusted YouTube embeds', () => {
  const html = sanitizeHelpHtml('<h2>Hướng dẫn</h2><table><tbody><tr><td colspan="2">Nội dung</td></tr></tbody></table><img src="/api/files/8/image" alt="Ảnh"><div data-youtube-video><iframe src="https://www.youtube-nocookie.com/embed/abc_123" allowfullscreen></iframe></div>');
  assert.match(html, /<h2>Hướng dẫn<\/h2>/);
  assert.match(html, /<td colspan="2">Nội dung<\/td>/);
  assert.match(html, /src="\/api\/files\/8\/image"/);
  assert.match(html, /src="https:\/\/www\.youtube-nocookie\.com\/embed\/abc_123"/);
});

test('help HTML removes executable markup, unsafe URLs and untrusted embeds', () => {
  const html = sanitizeHelpHtml('<p onclick="x()">Văn bản</p><script>x()</script><a href="&#x6a;avascript:x()">Liên kết</a><img src="javascript:x()" onerror="x()"><iframe src="https://example.invalid/embed/test"></iframe><iframe src="https://www.youtube.com/other"></iframe><svg><script>x()</script></svg>');
  assert.match(html, /Văn bản/);
  assert.doesNotMatch(html, /onclick|onerror|javascript|<script|<iframe|<svg/i);
});

test('existing published help is sanitized on read without changing stored data', async () => {
  const query = pool.query;
  const content = '<p onclick="x()">Bài cũ</p><script>x()</script>';
  pool.query = async () => [[{ id: 1, content_html: content }]];
  try {
    const article = await helpService.getBySlug('fixture', null);
    assert.equal(article.content_html, '<p>Bài cũ</p>');
    assert.equal(content, '<p onclick="x()">Bài cũ</p><script>x()</script>');
  } finally {
    pool.query = query;
  }
});
