require('dotenv').config();
process.env.TZ ||= 'Asia/Ho_Chi_Minh';
const pool = require('../src/utils/db');

const time = value => value ? new Date(value).getTime() : NaN;
const recoverRounds = (existing, events, manualCompletedAt) => {
  let starts = events.filter(event => event.action === 'signature_configured');
  if (!starts.length && ['signed_file_uploaded', 'signature_manually_completed']
    .some(action => events.filter(event => event.action === action).length > 1)) {
    return { rounds: existing, ambiguous: true };
  }
  if (!starts.length && !existing.length) {
    const dates = [events[0]?.created_at, manualCompletedAt].filter(value => Number.isFinite(time(value)));
    if (dates.length) starts = [{ created_at: dates.sort((a, b) => time(a) - time(b))[0] }];
  }
  if (new Set(starts.map(event => time(event.created_at))).size !== starts.length) {
    return { rounds: existing, ambiguous: true };
  }
  const assigned = new Map();
  let unmatched = false;
  const rounds = existing.map(round => {
    const exact = starts.find(event => time(event.created_at) === time(round.created_at));
    const event = exact || (round.back_office_note != null
      ? starts.find(item => time(item.created_at) >= time(round.created_at))
      : starts.findLast(item => time(item.created_at) <= time(round.created_at)));
    if (starts.length && round.back_office_note != null && !event) unmatched = true;
    if (event) {
      if (assigned.has(event)) assigned.set(event, null);
      else assigned.set(event, round);
    }
    return { ...round, configuration: event?.action === 'signature_configured' ? event : null,
      start_at: event?.created_at || round.created_at };
  });
  if (unmatched || [...assigned.values()].some(value => value === null)) return { rounds, ambiguous: true };
  for (const event of starts) {
    if (!assigned.has(event)) rounds.push({ id: null, created_at: event.created_at, start_at: event.created_at,
      configuration: event.action === 'signature_configured' ? event : null });
  }
  rounds.sort((a, b) => time(a.start_at) - time(b.start_at) || (a.id || 0) - (b.id || 0));
  for (const round of rounds) {
    const index = starts.indexOf(round.configuration);
    round.previous_configuration_at = index > 0 ? starts[index - 1].created_at : null;
  }
  return { rounds, ambiguous: false };
};

const deriveMilestones = (round, next, events, configs, manualCompletedAt) => {
  const start = time(round.start_at || round.created_at);
  const end = next ? time(next.start_at || next.created_at) : Infinity;
  const inWindow = value => {
    const time = new Date(value).getTime();
    return value && time >= start && time < end;
  };
  const ordered = events.filter(event => inWindow(event.created_at))
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  const manual = ordered.find(event => event.action === 'signature_manually_completed')?.created_at
    || (inWindow(manualCompletedAt) ? manualCompletedAt : null);
  const chairman = ordered.find(event => event.action === 'signed_file_uploaded')?.created_at || null;
  const roundConfigs = configs.filter(config => round.configuration
    ? time(config.created_at) <= start
      && (!round.previous_configuration_at || time(config.created_at) > time(round.previous_configuration_at))
    : inWindow(config.created_at));
  const rawEvidence = round.configuration?.changed_fields;
  const evidence = typeof rawEvidence === 'string' ? JSON.parse(rawEvidence) : rawEvidence || {};
  const matches = (key, actual) => {
    const raw = evidence[key]?.new;
    if (raw == null) return true;
    const expected = (Array.isArray(raw) ? raw : String(raw).split(',')).map(value => String(value).trim()).filter(Boolean);
    if (expected.some(value => !/^[1-9]\d*$/.test(value))) return false;
    const expectedValues = key === 'documents' ? [...new Set(expected)] : expected;
    const actualValues = key === 'documents' ? [...new Set(actual.map(String))] : actual.map(String);
    return JSON.stringify(expectedValues.sort()) === JSON.stringify(actualValues.sort());
  };
  const primary = roundConfigs.filter(config => config.kind !== 'initial');
  const initials = roundConfigs.filter(config => config.kind === 'initial');
  const fullySigned = primary.length > 0 && configs.every(config => Number.isFinite(time(config.created_at)))
    && roundConfigs.every(config => inWindow(config.signed_at))
    && matches('signers', primary.map(config => config.user_id))
    && matches('initial_signers', initials.map(config => config.user_id))
    && matches('documents', roundConfigs.map(config => config.document_id || config.file_id).filter(Boolean));
  const normal = fullySigned ? roundConfigs.reduce((latest, config) =>
    !latest || new Date(config.signed_at) > new Date(latest) ? config.signed_at : latest, null) : null;
  const completed = normal && (!manual || new Date(normal) <= new Date(manual)) ? normal : manual;
  return {
    signing_completed_at: completed,
    completion_source: completed ? (completed === normal ? 'normal' : 'manual') : null,
    chairman_uploaded_at: chairman
  };
};

async function main({ apply = process.argv.includes('--apply') } = {}) {
  let afterId = 0;
  let examined = 0;
  let updated = 0;
  let unknown = 0;
  let created = 0;
  let candidates = 0;
  let ambiguous = 0;
  while (true) {
    const [proposals] = await pool.query(`SELECT p.id,p.signature_completed_at FROM station_proposals p
      WHERE p.id>? AND (EXISTS(SELECT 1 FROM proposal_signature_rounds r WHERE r.proposal_id=p.id)
        OR EXISTS(SELECT 1 FROM proposal_activity_logs a WHERE a.proposal_id=p.id AND
          a.action IN ('signature_configured','signature_manually_completed','signed_file_uploaded'))
        OR p.signature_completed_at IS NOT NULL OR p.signed_file_id IS NOT NULL
        OR EXISTS(SELECT 1 FROM proposal_signature_configs c WHERE c.proposal_id=p.id))
      ORDER BY p.id LIMIT 200`, [afterId]);
    if (!proposals.length) break;
    for (const proposal of proposals) {
      const connection = apply ? await pool.getConnection() : pool;
      try {
        if (apply) {
          await connection.beginTransaction();
          const [[locked]] = await connection.query(
            'SELECT id,signature_completed_at FROM station_proposals WHERE id=? FOR UPDATE', [proposal.id]);
          if (!locked) throw new Error(`Proposal disappeared during backfill: ${proposal.id}`);
          proposal.signature_completed_at = locked.signature_completed_at;
        }
        const [existing] = await connection.query(
          'SELECT * FROM proposal_signature_rounds WHERE proposal_id=? ORDER BY created_at,id', [proposal.id]);
        const [events] = await connection.query(`SELECT action,created_at,changed_fields FROM proposal_activity_logs
          WHERE proposal_id=? AND action IN ('signature_configured','signature_manually_completed','signed_file_uploaded') ORDER BY created_at,id`, [proposal.id]);
        const [configs] = await connection.query(`SELECT created_at,signed_at,user_id,document_id,file_id,'primary' AS kind
          FROM proposal_signature_configs WHERE proposal_id=?
          UNION ALL SELECT created_at,signed_at,user_id,document_id,file_id,'initial' AS kind
          FROM proposal_initial_signature_configs WHERE proposal_id=?`, [proposal.id, proposal.id]);
        const recovery = recoverRounds(existing, events, proposal.signature_completed_at);
        if (recovery.ambiguous) {
          ambiguous++;
          console.warn(`[signature-milestones] proposal=${proposal.id} ambiguous_rounds=true`);
          if (apply) await connection.commit();
          continue;
        }
        const rounds = recovery.rounds;
        if (!rounds.length) {
          unknown++;
        }
        for (let index = 0; index < rounds.length; index++) {
          const round = rounds[index];
          examined++;
          const derived = deriveMilestones(round, rounds[index + 1], events, configs, proposal.signature_completed_at);
          if (!(round.signing_completed_at || derived.signing_completed_at) || !(round.chairman_uploaded_at || derived.chairman_uploaded_at)) unknown++;
          if (!round.id && apply) {
            const [inserted] = await connection.query(
              'INSERT INTO proposal_signature_rounds (proposal_id,created_at) VALUES (?,?)', [proposal.id, round.created_at]);
            round.id = inserted.insertId;
            created++;
          }
          if (!(!round.signing_completed_at && derived.signing_completed_at)
            && !(!round.chairman_uploaded_at && derived.chairman_uploaded_at)) continue;
          candidates++;
          if (!apply) {
            console.log(`[signature-milestones] proposal=${proposal.id} round=${round.id} completion=${!!derived.signing_completed_at} chairman=${!!derived.chairman_uploaded_at}`);
            continue;
          }
          const [result] = await connection.query(`UPDATE proposal_signature_rounds
            SET completion_source=IF(signing_completed_at IS NULL AND ? IS NOT NULL,?,completion_source),
                signing_completed_at=COALESCE(signing_completed_at,?),
                chairman_uploaded_at=COALESCE(chairman_uploaded_at,?),updated_at=updated_at
            WHERE id=? AND proposal_id=? AND ((signing_completed_at IS NULL AND ? IS NOT NULL)
              OR (chairman_uploaded_at IS NULL AND ? IS NOT NULL))`,
          [derived.signing_completed_at, derived.completion_source, derived.signing_completed_at,
            derived.chairman_uploaded_at, round.id, proposal.id, derived.signing_completed_at, derived.chairman_uploaded_at]);
          updated += result.affectedRows;
        }
        if (apply) await connection.commit();
      } catch (error) {
        if (apply) await connection.rollback();
        throw error;
      } finally { if (apply) connection.release(); }
    }
    afterId = proposals.at(-1).id;
  }
  const result = { examined, candidates, created, updated, missing_dates: unknown, ambiguous };
  console.log(`[signature-milestones] mode=${apply ? 'APPLY' : 'DRY-RUN'} ${Object.entries(result).map(([key, value]) => `${key}=${value}`).join(' ')}`);
  return result;
}

module.exports = { deriveMilestones, recoverRounds, main };
if (require.main === module) main().catch(error => {
  console.error('[signature-milestones]', error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
