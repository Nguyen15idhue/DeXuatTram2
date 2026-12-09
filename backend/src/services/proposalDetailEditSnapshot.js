const crypto = require('node:crypto');

const encode = (value, ancestors = new Set()) => {
  if (value === null) return ['null'];
  if (typeof value === 'string') return ['string', value];
  if (typeof value === 'boolean') return ['boolean', value];
  if (typeof value === 'number' && Number.isFinite(value)
    && (!Number.isInteger(value) || Number.isSafeInteger(value))) {
    return ['number', Object.is(value, -0) ? '-0' : String(value)];
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) return ['date', value.toISOString()];
  if (!value || typeof value !== 'object') throw new TypeError('Giá trị snapshot không hợp lệ');
  if (ancestors.has(value)) throw new TypeError('Snapshot không được chứa tham chiếu vòng');
  if (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new TypeError('Kiểu dữ liệu snapshot không được hỗ trợ');
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== 'string')) throw new TypeError('Khóa snapshot không hợp lệ');
  for (const key of keys) {
    if (Array.isArray(value) && key === 'length') continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')
      || (Array.isArray(value) && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length))) {
      throw new TypeError('Thuộc tính snapshot không hợp lệ');
    }
  }
  ancestors.add(value);
  const result = Array.isArray(value)
    ? ['array', Array.from(value, item => encode(item, ancestors))]
    : ['object', Object.keys(value).sort().map(key => [key, encode(value[key], ancestors)])];
  ancestors.delete(value);
  return result;
};

const token = value => crypto.createHash('sha256').update(JSON.stringify(encode(value))).digest('hex');

module.exports = { token };
