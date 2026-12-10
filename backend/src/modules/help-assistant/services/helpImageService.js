const pool = require('../../../utils/db');

function parseJson(value) {
  if (typeof value !== 'string') return value;
  return JSON.parse(value);
}

function referencesImage(value, fileId) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(item => referencesImage(item, fileId));
  if (value.type === 'image' && isImageUrl(value.attrs?.src, fileId)) return true;
  return Array.isArray(value.content) && referencesImage(value.content, fileId);
}

function isImageUrl(value, fileId) {
  if (typeof value !== 'string') return false;
  const match = /^\/api\/files\/([1-9]\d*)\/image(?:\?[^#]*)?$/.exec(value);
  return !!match && match[1] === String(fileId);
}

async function canReadHelpImage(file, role) {
  if (!/^help-images\//.test(file.storage_key || '') ||
      !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.mime_type)) return false;
  const [articles] = await pool.query(
    "SELECT roles, content_json, images FROM help_articles WHERE status = 'published'"
  );
  for (const article of articles) {
    const roles = article.roles == null ? null : parseJson(article.roles);
    if (roles !== null && (!Array.isArray(roles) || !roles.includes(role || 'guest'))) continue;
    const doc = article.content_json == null ? null : parseJson(article.content_json);
    const images = article.images == null ? [] : parseJson(article.images);
    if (referencesImage(doc, file.id) ||
        (Array.isArray(images) && images.some(image => isImageUrl(typeof image === 'string' ? image : image?.url, file.id)))) return true;
  }
  return false;
}

module.exports = { canReadHelpImage, isImageUrl, referencesImage };
