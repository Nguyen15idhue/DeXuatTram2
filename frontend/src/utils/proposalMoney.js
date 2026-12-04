const MONEY_KEY = /(?:^|_)(?:gia|don_gia|thanh_tien|so_tien|chi_phi|dat_coc|tong_gia_tri)(?:_|$)|^investment_cost$/i;

export const isProposalMoneyField = (field) => {
  if (!field) return false;
  const type = field.type || field.column_type;
  if (type && !['number', 'formula'].includes(type)) return false;
  let formula = field.formula_config || {};
  if (typeof formula === 'string') {
    try { formula = JSON.parse(formula); } catch { formula = {}; }
  }
  const unit = String(field.unit || formula.unit || '').trim().toLowerCase();
  return MONEY_KEY.test(field.key || '') || ['vnd', 'vnđ', 'đ', '₫'].includes(unit);
};

export const formatProposalMoney = (value, unit = '') => {
  if (value === null || value === undefined || value === '') return '—';
  const text = String(value).trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return String(value);
  const whole = match[2].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${match[1]}${whole}${match[3] ? `,${match[3]}` : ''}${unit ? ` ${unit}` : ''}`;
};
