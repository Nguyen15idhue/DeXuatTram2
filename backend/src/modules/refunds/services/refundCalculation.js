const decimal = (value, maxScale) => {
  const text = String(value);
  if (!/^\d+(?:\.\d+)?$/.test(text)) throw new Error('Số tiền hoặc tỷ lệ không hợp lệ');
  const [whole, fraction = ''] = text.split('.');
  if (fraction.length > maxScale) throw new Error('Số tiền hoặc tỷ lệ vượt độ chính xác cho phép');
  return BigInt(whole + fraction.padEnd(maxScale, '0'));
};
const selectPolicy = policies => [...policies].sort((a, b) => {
  const rateA = decimal(a.rate, 4), rateB = decimal(b.rate, 4);
  if (rateA !== rateB) return rateA > rateB ? -1 : 1;
  if (a.max_amount == null && b.max_amount != null) return -1;
  if (a.max_amount != null && b.max_amount == null) return 1;
  if (a.max_amount != null && b.max_amount != null) {
    const capA = BigInt(a.max_amount), capB = BigInt(b.max_amount);
    if (capA !== capB) return capA > capB ? -1 : 1;
  }
  const aId = BigInt(a.id), bId = BigInt(b.id);
  return aId < bId ? -1 : aId > bId ? 1 : 0;
})[0] || null;
const calculate = (totalCost, policy) => {
  const cost = decimal(totalCost, 4);
  const rate = decimal(policy.rate, 4);
  if (rate > 1000000n) throw new Error('Tỷ lệ hoàn tiền không hợp lệ');
  const divisor = 10000000000n;
  let amount = (cost * rate + divisor / 2n) / divisor;
  if (policy.max_amount != null && amount > BigInt(policy.max_amount)) amount = BigInt(policy.max_amount);
  return amount.toString();
};

module.exports = { selectPolicy, calculate };
