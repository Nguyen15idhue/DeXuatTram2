const pool = require('../../../utils/db');
const dynamicUtils = require('../../dynamic-data/services/dynamicUtils');
const adminUserService = require('../../identity/accounts/adminUser.service');

const userId = (value) => {
  let parsed = value;
  if (typeof value === 'string' && value.trim().startsWith('{')) {
    try { parsed = JSON.parse(value); } catch { return null; }
  }
  const raw = parsed && typeof parsed === 'object'
    ? (parsed.id ?? parsed.user_id ?? parsed.value) : parsed;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

const enrichProposalPeople = async (proposal, fields, viewer) => {
  const userFields = fields.filter(field => field.type === 'user');
  const normalized = { ...proposal, custom_data: { ...(proposal.custom_data || {}) } };
  const ids = new Set();
  for (const field of userFields) {
    const value = normalized[field.key] ?? normalized.custom_data[field.key];
    const id = userId(value);
    if (!id) continue;
    ids.add(id);
    const parsed = typeof value === 'string' && value.trim().startsWith('{') ? JSON.parse(value) : value;
    if (normalized[field.key] !== undefined) normalized[field.key] = parsed;
    if (normalized.custom_data[field.key] !== undefined) normalized.custom_data[field.key] = parsed;
  }
  const ownerId = userId(proposal.user_id);
  if (ownerId) ids.add(ownerId);
  if (!ids.size) return { proposal: normalized, userDetailAccess: {} };
  const [users] = await pool.query(
    `SELECT id, full_name, role FROM users WHERE id IN (${[...ids].map(() => '?').join(',')})`,
    [...ids]
  );
  const names = new Map(users.map(user => [Number(user.id), user.full_name || '']));
  const branch = ['SALES', 'NPP'].includes(viewer.role)
    ? new Set(await adminUserService.getBranchIds(viewer.id)) : new Set();
  const userDetailAccess = Object.fromEntries(users.map(user => {
    const id = Number(user.id);
    const canView = viewer.role === 'SUPER_ADMIN'
      || (viewer.role === 'ADMIN' && user.role !== 'SUPER_ADMIN')
      || (['SALES', 'NPP'].includes(viewer.role) && branch.has(id));
    return [id, canView];
  }));
  return {
    proposal: await dynamicUtils.enrichUserFields(normalized, fields, names),
    userDetailAccess
  };
};

module.exports = { enrichProposalPeople };
