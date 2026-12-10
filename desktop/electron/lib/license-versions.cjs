'use strict';
// الجزء 3.6.7 — الإصدارات المسموحة. بنود مفصولة بفواصل:
//   x.y.z (وحده) = حتى هذا الإصدار | =x.y.z = محدد | x.y.z-x.y.z = من أدنى إلى أعلى
const V = '(\\d{1,4}\\.\\d{1,4}\\.\\d{1,4})';
const ITEM = new RegExp(`^(?:=${V}|${V}-${V})$`);
const ONE = new RegExp(`^${V}$`);
const cmp = (a, b) => {
  const x = a.split('.').map(Number); const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};
// يرجع قائمة نطاقات [أدنى، أعلى] أو null إن كانت الصيغة غير صالحة
function parseSpec(spec) {
  if (typeof spec !== 'string' || spec.length > 200) return null;
  if (ONE.test(spec)) return [['0.0.0', spec]];
  const out = [];
  for (const item of spec.split(',')) {
    const m = ITEM.exec(item);
    if (!m) return null;
    const range = m[1] ? [m[1], m[1]] : [m[2], m[3]];
    if (cmp(range[0], range[1]) > 0) return null;
    out.push(range);
  }
  return out;
}
const isSpec = (s) => parseSpec(s) !== null;
const allows = (spec, version) => ONE.test(version) && (parseSpec(spec) || []).some(([a, b]) => cmp(version, a) >= 0 && cmp(version, b) <= 0);
module.exports = { parseSpec, isSpec, allows };
