export const invalidateReportPreview = (state) => ({
  ...state,
  ready: false,
  proof: "",
  previewBlob: null,
  docxBlob: null,
  warnings: [],
  blocking: [],
});

export const hydrateReportFields = (fields, shared, draft = {}) =>
  Object.fromEntries((fields || []).map((field) => {
    const entry = Object.hasOwn(shared, field.key)
      && Object.hasOwn(shared[field.key], field.type)
      ? shared[field.key][field.type]
      : undefined;
    return [
      field.key,
      entry !== undefined
        ? entry
        : Object.hasOwn(draft, field.key)
          ? draft[field.key]
          : String(field.value ?? ""),
    ];
  }));

export const shareReportField = ({
  states, templatesByModel, sourceModel, group, field, value,
}) => Object.fromEntries(Object.entries(states).map(([model, state]) => {
  if (model === sourceModel) return [model, state];
  const template = (templatesByModel[model] || []).find(
    (item) => String(item.id) === String(state.templateId),
  );
  const fields = group === "values" ? template?.fields : template?.input_fields;
  if (!fields?.some((target) => target.key === field.key && target.type === field.type)) {
    return [model, state];
  }
  if (Object.hasOwn(state[group] || {}, field.key) && state[group][field.key] === value) {
    return [model, state];
  }
  return [model, invalidateReportPreview({
    ...state,
    [group]: { ...state[group], [field.key]: value },
  })];
}));
