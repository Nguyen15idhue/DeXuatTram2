const fail = message => Object.assign(new Error(message), { statusCode: 400 });
const MAX_TOTAL_CENTS = 999999999999999999n;

const centsOf = value => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
};

const money = cents => `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;

const calculate = rows => {
  if (!Array.isArray(rows)) throw fail('Bảng trụ chốt không hợp lệ');
  let totalCents = 0n;
  const calculated = rows.map((row, index) => {
    const quantity = row?.so_luong;
    const validQuantity = (typeof quantity === 'string' || typeof quantity === 'number')
      && String(quantity).trim() !== ''
      && Number.isSafeInteger(Number(quantity))
      && Number(quantity) > 0
      && Number(quantity) <= 2147483647;
    const price = centsOf(row?.gia_chot);
    if (!validQuantity || price === null) throw fail(`Dòng ${index + 1}: số lượng hoặc giá chốt không hợp lệ`);
    const amount = BigInt(Number(quantity)) * price;
    totalCents += amount;
    if (totalCents > MAX_TOTAL_CENTS) throw fail('Tổng giá trị trụ chốt không hợp lệ');
    return { ...row, thanh_tien: money(amount) };
  });
  return { rows: calculated, total: money(totalCents) };
};

module.exports = { centsOf, calculate };
