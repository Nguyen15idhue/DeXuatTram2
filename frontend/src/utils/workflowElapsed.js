export function parseWorkflowTime(value) {
  if (!value) return null;
  const text = typeof value === 'string' ? value.trim() : value;
  const normalized = typeof text === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(text)
    ? `${text.replace(' ', 'T')}+07:00` : text;
  const time = new Date(normalized).getTime();
  return Number.isFinite(time) ? time : null;
}

export function formatWorkflowElapsed(value, now = Date.now()) {
  const time = parseWorkflowTime(value);
  if (time === null || time > now) return null;
  const hours = Math.floor((now - time) / 3600000);
  return hours < 24 ? `${hours} giờ` : `${Math.floor(hours / 24)} ngày`;
}
