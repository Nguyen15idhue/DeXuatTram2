import { test } from "node:test";
import assert from "node:assert/strict";
import { hydrateReportFields, shareReportField } from "./proposalReportSharedData.js";

test("hydrates matching input keys chosen later, preserving cleared values and zero", () => {
  const fields = [
    { key: "investor", type: "text", value: "Default" },
    { key: "cost", type: "number", value: "100" },
    { key: "delivery", type: "date", value: "2026-12-01" },
  ];
  assert.deepEqual(hydrateReportFields(fields, {
    investor: { text: "" }, cost: { number: "0" }, delivery: { text: "Not a date" },
  }), { investor: "", cost: "0", delivery: "2026-12-01" });
});

test("shares both ways only within the same group and type and invalidates affected PDFs", () => {
  const field = { key: "investor", type: "text" };
  const templatesByModel = {
    NQ: [{ id: 1, fields: [field], input_fields: [] }],
    LK: [{ id: 2, fields: [field], input_fields: [{ key: "investor", type: "number" }] }],
  };
  const ready = { ready: true, proof: "proof", previewBlob: "pdf", warnings: ["old"], blocking: [] };
  const states = {
    NQ: { ...ready, templateId: "1", values: { investor: "Old" } },
    LK: { ...ready, templateId: "2", values: { investor: "Old" }, inputs: { investor: "123" }, signers: [7] },
  };
  const updated = shareReportField({
    states, templatesByModel, sourceModel: "NQ", group: "values", field, value: "New",
  });
  assert.equal(updated.LK.values.investor, "New");
  assert.equal(updated.LK.inputs.investor, "123");
  assert.deepEqual(updated.LK.signers, [7]);
  assert.equal(updated.LK.ready, false);
  assert.equal(updated.LK.previewBlob, null);
  assert.equal(updated.LK.proof, "");
  assert.deepEqual(updated.LK.warnings, []);
  assert.equal(updated.NQ, states.NQ);
  const reverse = shareReportField({
    states: updated, templatesByModel, sourceModel: "LK", group: "values", field, value: "",
  });
  assert.equal(reverse.NQ.values.investor, "");
  assert.equal(reverse.NQ.ready, false);
  const incompatible = shareReportField({
    states, templatesByModel, sourceModel: "NQ", group: "inputs", field, value: "Name",
  });
  assert.equal(incompatible.LK, states.LK);
});

test("model-specific keys and unchanged shared values preserve the other PDF", () => {
  const state = { templateId: 2, inputs: { shared: "same" }, ready: true, proof: "proof" };
  const templatesByModel = { LK: [{
    id: 2, input_fields: [{ key: "shared", type: "text" }],
  }] };
  for (const [key, value] of [["private", "new"], ["shared", "same"]]) {
    const result = shareReportField({
      states: { LK: state }, templatesByModel, sourceModel: "NQ", group: "inputs",
      field: { key, type: "text" }, value,
    });
    assert.equal(result.LK, state);
  }
});
