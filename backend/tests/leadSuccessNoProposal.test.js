const { test } = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const leads = require('../src/modules/leads/services/leadService');
const access = require('../src/modules/leads/services/leadAccessService');
const consultation = require('../src/modules/leads/services/leadConsultationService');
const journey = require('../src/modules/leads/services/journeyActivityService');
const sync = require('../src/modules/leads/services/journeySyncService');
const assignments = require('../src/modules/leads/services/leadAssignmentService');

const admin = { id: 2, role: 'ADMIN' };
const superAdmin = { id: 1, role: 'SUPER_ADMIN' };
const targetDept = 'Trung tâm KD miền Bắc';

const baseLead = {
  id: 7, journey_id: 11, journey_code: 'J-0011', lead_code: 'LD-000007',
  full_name: 'Khách mẫu', phone: '0900000000', email: null, address: null,
  province: 'Hà Nội', ward: 'Cầu Giấy', region: 'Bac',
  customer_type: null, source: null, note: null,
  customer_classification: 'TIEM_NANG', sales_outcome: null,
  consultation_status: 'CONSULTING', stage: 'QUALIFIED',
  assigned_user_id: null, assigned_department: targetDept,
  assigned_at: null, custom_data: '{}', external_crm_id: null,
  created_by: 5, created_at: new Date(), updated_at: new Date(),
};

function updateFixture(t, { lead = {}, after } = {}) {
  const state = { lead: { ...baseLead, ...lead }, saved: false };
  let proposalChecks = 0;
  const conn = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    query: async (sql) => {
      if (sql.startsWith('SELECT id FROM leads')) return [[{ id: state.lead.id }]];
      if (sql.startsWith('SELECT l.*')) return [[state.saved && after ? after : state.lead]];
      if (sql.startsWith('UPDATE leads SET')) { state.saved = true; return [[]]; }
      if (sql.includes('station_proposals')) { proposalChecks += 1; return [[]]; }
      assert.fail(`Unexpected SQL: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => conn);
  t.mock.method(pool, 'query', async (sql) => {
    if (sql.startsWith('SELECT l.*')) return [[state.lead]];
    assert.fail(`Unexpected pool SQL: ${sql}`);
  });
  t.mock.method(access, 'permissions', async () => ({
    can_view: true, can_consult: true, can_write_general: true, can_assign: true,
  }));
  t.mock.method(consultation, 'assertUpdateAllowed', async () => {});
  t.mock.method(consultation, 'afterUpdate', async () => {});
  t.mock.method(journey, 'log', async () => {});
  t.mock.method(sync, 'recomputeStage', async () => {});
  return { state, proposalChecks: () => proposalChecks };
}

test('SUPER_ADMIN may save SUCCESS without an existing proposal', async (t) => {
  const fx = updateFixture(t, { after: { ...baseLead, sales_outcome: 'SUCCESS', stage: 'TVBH' } });
  const updated = await leads.updateLead(baseLead.id, { sales_outcome: 'SUCCESS' }, superAdmin, { source: 'admin' });
  assert.equal(updated.sales_outcome, 'SUCCESS');
  assert.equal(fx.proposalChecks(), 0);
});

test('another role is rejected when changing a Lead to SUCCESS without a proposal', async (t) => {
  const fx = updateFixture(t, { after: { ...baseLead, sales_outcome: 'SUCCESS', stage: 'TVBH' } });
  await assert.rejects(
    () => leads.updateLead(baseLead.id, { sales_outcome: 'SUCCESS' }, admin, { source: 'admin' }),
    { statusCode: 409 },
  );
  assert.equal(fx.proposalChecks(), 1);
});

test('another role may still edit a Lead already SUCCESS without a proposal', async (t) => {
  const fx = updateFixture(t, {
    lead: { sales_outcome: 'SUCCESS', stage: 'TVBH' },
    after: { ...baseLead, sales_outcome: 'SUCCESS', stage: 'TVBH', note: 'ghi chú' },
  });
  const updated = await leads.updateLead(baseLead.id, { note: 'ghi chú' }, admin, { source: 'admin' });
  assert.equal(updated.note, 'ghi chú');
  assert.equal(fx.proposalChecks(), 0);
});

test('assigning a Lead already SUCCESS without a proposal no longer fails', async (t) => {
  const lead = { ...baseLead, sales_outcome: 'SUCCESS', stage: 'TVBH' };
  const target = {
    id: 9, full_name: 'GĐKV Bắc', role: 'SALES', status: 'ACTIVE',
    custom_data: JSON.stringify({ department: targetDept, chuc_vu: 'Giám đốc Khu vực' }),
  };
  const actorRow = { id: admin.id, role: 'ADMIN', status: 'ACTIVE', custom_data: '{}' };
  const conn = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    query: async (sql) => {
      if (sql.includes('station_proposals')) return [[]];
      if (sql.includes('FOR UPDATE')) return [[lead]];
      if (sql.startsWith('SELECT * FROM leads WHERE id = ?')) return [[{ ...lead, assigned_user_id: 9 }]];
      if (sql.includes('full_name')) return [[target]];
      if (sql.includes('FROM users')) return [[actorRow]];
      if (sql.startsWith('UPDATE lead_assignments SET ended_at')) return [[]];
      if (sql.startsWith('INSERT INTO lead_assignments')) return [{ insertId: 77 }, []];
      if (sql.startsWith('UPDATE leads SET')) return [[]];
      assert.fail(`Unexpected SQL: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => conn);
  t.mock.method(access, 'permissions', async () => ({ can_view: true, can_consult: true, can_assign: true }));
  t.mock.method(consultation, 'onAssignment', async () => {});
  t.mock.method(journey, 'log', async () => {});
  t.mock.method(sync, 'recomputeStage', async () => {});
  const result = await assignments.assignLead(lead.id, target.id, admin, { source: 'admin' });
  assert.equal(result.assignment.id, 77);
  assert.equal(result.lead.assigned_user_id, 9);
});
