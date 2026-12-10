const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { signAccessToken } = require('../src/modules/identity/sessions/accessTokens');
const admin = require('../src/modules/identity/sessions/sessionAdminService');

module.exports = async function checkSessionAdministration(setup, sessions, base) {
  const ids = [7001, 7002, 7003, 7004, 7005, 7006, 7007, 7008];
  const roles = ['SUPER_ADMIN', 'ADMIN', 'SALES', 'CTV', 'NPP', 'MKT', 'SUPER_ADMIN', 'CTV'];
  const credentials = async (id, version = 0) => {
    const session = await sessions.createSession(id, version, false);
    return {
      ...session,
      access: signAccessToken({ userId: id, sessionId: session.id, tokenVersion: version }, process.env.ACCESS_TOKEN_SECRET),
    };
  };
  const request = (url, token, body) => fetch(base + url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const endpoint = '/api/admin/auth-sessions';
  try {
    for (let i = 0; i < ids.length; i++) {
      await setup.query(
        `INSERT INTO users (id, full_name, email, password, role, status)
         VALUES (?, ?, ?, 'fixture-unused', ?, 'ACTIVE')`,
        [ids[i], `Session fixture ${ids[i]}`, `session-${ids[i]}@example.test`, roles[i]]
      );
    }
    const manager = await credentials(7001);
    const target = await credentials(7007);
    const other = await credentials(7007);
    const legacy = id => jwt.sign({ id, tokenVersion: 0 }, process.env.JWT_SECRET, { expiresIn: '15m' });
    const oldToken = legacy(7007);
    assert.equal((await fetch(base + endpoint)).status, 401);
    for (const id of ids.slice(1, 6)) {
      const forbidden = await credentials(id);
      assert.equal((await request(endpoint, forbidden.access)).status, 403);
      assert.equal((await request(`${endpoint}/${target.id}/revoke`, forbidden.access, { user_id: 7007 })).status, 403);
      assert.equal((await request(`${endpoint}/users/7007/revoke-all`, forbidden.access, { expected_version: 0 })).status, 403);
    }
    for (const query of ['page=0', 'limit=101', 'status=unknown', 'user_id=7007bad', 'search=a&search=b']) {
      assert.equal((await request(`${endpoint}?${query}`, manager.access)).status, 400);
    }
    const response = await request(`${endpoint}?user_id=7007&status=ALL&limit=1`, manager.access);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const listing = await response.json();
    assert.equal(listing.pagination.total, 2);
    assert.equal(listing.pagination.totalPages, 2);
    assert.equal(listing.data.length, 1);
    assert.equal(listing.account.token_version, 0);
    assert.deepEqual(Object.keys(listing.data[0]).sort(), [
      'id', 'user_id', 'full_name', 'email', 'role', 'user_token_version', 'remember', 'created_at',
      'last_activity_at', 'expires_at', 'revoked_at', 'revoke_reason', 'status', 'is_current',
    ].sort());
    assert.doesNotMatch(JSON.stringify(listing), /refresh_hash|password|accessToken|token_hash/);
    assert.ok(!JSON.stringify(listing).includes(target.token));
    const next = await (await request(`${endpoint}?user_id=7007&status=ALL&limit=1&page=2`, manager.access)).json();
    assert.notEqual(next.data[0].id, listing.data[0].id);
    const current = await (await request(`${endpoint}?user_id=7001`, manager.access)).json();
    assert.equal(current.data[0].is_current, true);
    assert.equal(current.data[0].status, 'ACTIVE');
    assert.match(current.data[0].created_at, /Z$/);

    await setup.query('UPDATE auth_sessions SET expires_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND) WHERE id = ?', [other.id]);
    const expired = await (await request(`${endpoint}?user_id=7007&status=EXPIRED`, manager.access)).json();
    assert.equal(expired.data[0].id, other.id);
    await setup.query('UPDATE auth_sessions SET expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 1 DAY) WHERE id = ?', [other.id]);
    assert.equal((await request(`${endpoint}/${target.id}/revoke`, manager.access, { user_id: 7008 })).status, 404);
    assert.equal((await request(`${endpoint}/bad/revoke`, manager.access, { user_id: 7007 })).status, 400);
    await sessions.assertActiveSession(target.id, 7007, 0);
    const single = await request(`${endpoint}/${target.id}/revoke`, manager.access, { user_id: 7007 });
    assert.equal(single.status, 200);
    const singleData = (await single.json()).data;
    assert.equal(singleData.affected_sessions, 1);
    assert.equal(singleData.current_revoked, false);
    assert.match(singleData.audit_warning, /không ghi được nhật ký bảo mật/);
    assert.equal((await request('/api/admin/reports', target.access)).status, 401);
    assert.equal((await request('/api/proposals', target.access)).status, 401);
    assert.equal((await request('/api/admin/reports', other.access)).status, 200);
    assert.equal((await request('/api/admin/reports', oldToken)).status, 200);
    await assert.rejects(sessions.rotateRefreshToken(target.token, false), { code: 'SESSION_INVALID' });
    assert.equal((await request(`${endpoint}/${target.id}/revoke`, manager.access, { user_id: 7007 })).status, 409);

    const all = await request(`${endpoint}/users/7007/revoke-all`, manager.access, { expected_version: 0 });
    assert.equal(all.status, 200);
    assert.equal((await request('/api/admin/reports', oldToken)).status, 401);
    assert.equal((await request('/api/admin/reports', other.access)).status, 401);
    await assert.rejects(sessions.rotateRefreshToken(other.token, false), { code: 'SESSION_INVALID' });
    const fresh = await credentials(7007, 1);
    assert.equal((await request(`${endpoint}/users/7007/revoke-all`, manager.access, { expected_version: 0 })).status, 409);
    await sessions.assertActiveSession(fresh.id, 7007, 1);
    const [revoked, rotation] = await Promise.all([
      request(`${endpoint}/users/7007/revoke-all`, manager.access, { expected_version: 1 }),
      sessions.rotateRefreshToken(fresh.token, false).then(() => 'rotated', error => error.code),
    ]);
    assert.equal(revoked.status, 200);
    assert.ok(['rotated', 'SESSION_INVALID'].includes(rotation));
    await assert.rejects(sessions.assertActiveSession(fresh.id, 7007, 1), { code: 'SESSION_INVALID' });
    const classified = await (await request(`${endpoint}?user_id=7007&status=REVOKED`, manager.access)).json();
    assert.equal(classified.pagination.total, 3);

    const legacyOnly = legacy(7008);
    const empty = await (await request(`${endpoint}?user_id=7008`, manager.access)).json();
    assert.equal(empty.data.length, 0);
    assert.equal(empty.account.id, 7008);
    assert.equal((await request('/api/admin/reports', legacyOnly)).status, 200);
    assert.equal((await request(`${endpoint}/users/7008/revoke-all`, manager.access, { expected_version: 0 })).status, 200);
    assert.equal((await request('/api/admin/reports', legacyOnly)).status, 401);
    await assert.rejects(admin.revoke({ id: manager.id, userId: 7001 }, {
      id: 7002, role: 'SUPER_ADMIN', tokenVersion: 0,
    }), { status: 403 });
    await sessions.assertActiveSession(manager.id, 7001, 0);

    const secondManager = await credentials(7001);
    const self = await request(`${endpoint}/${manager.id}/revoke`, manager.access, { user_id: 7001 });
    assert.equal(self.status, 200);
    assert.equal((await self.json()).data.current_revoked, true);
    assert.equal((await request(endpoint, manager.access)).status, 401);
    assert.equal((await request(endpoint, secondManager.access)).status, 200);
    const selfAll = await request(`${endpoint}/users/7001/revoke-all`, secondManager.access, { expected_version: 0 });
    assert.equal(selfAll.status, 200);
    assert.equal((await selfAll.json()).data.current_revoked, true);
    assert.equal((await request(endpoint, secondManager.access)).status, 401);
  } finally {
    await setup.query('DELETE FROM users WHERE id IN (?)', [ids]);
  }
};
