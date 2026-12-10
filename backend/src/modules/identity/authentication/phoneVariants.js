function phoneVariants(value) {
  const raw = String(value || '').trim();
  if (!raw) return [];
  const digits = raw.replace(/[^\d]/g, '');
  const set = new Set([raw]);
  if (digits) {
    set.add(digits);
    if (digits.startsWith('84') && digits.length > 9) set.add(`0${digits.slice(2)}`);
    if (digits.startsWith('0')) set.add(digits.slice(1));
  }
  return [...set];
}

module.exports = { phoneVariants };
