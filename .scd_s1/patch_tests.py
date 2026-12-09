# -*- coding: utf-8 -*-
import io, sys
p = 'tests/detainees-form.test.ts'
s = io.open(p, encoding='utf-8', newline='').read()
if 'SECURECASEDESK_WIN_S1' in s:
    print('• tests/detainees-form.test.ts: مُطبَّق مسبقاً'); sys.exit(0)
anchor = "  test('referral date is optional but must be valid and not before admission', () => {\n"
assert s.count(anchor) == 1, 'anchor'
new = """  // SECURECASEDESK_WIN_S1: تاريخ الإحالة إلى النيابة/المحكمة قد يكون مستقبلياً (موعد إحالة مجدول).
  test('referral date may be in the future (scheduled referral) but never before admission', () => {
    const next = buildDetentionInput({ ...base(), referral: { d: '1', m: '12', y: '2026' } }, NOW);
    assert.equal(next.ok && next.input.period?.prosecution_referral_date, new Date(2026, 11, 1).getTime());
    const far = buildDetentionInput({ ...base(), referral: { d: '15', m: '3', y: '2027' } }, NOW);
    assert.equal(far.ok && far.input.period?.prosecution_referral_date, new Date(2027, 2, 15).getTime());
    assert.match(err({ ...base(), referral: { d: '24', m: '11', y: '2026' } }), /لا يسبق/);
    assert.match(err({ ...base(), referral: { d: '31', m: '2', y: '2027' } }), /إحالة/);
  });

"""
s = s.replace(anchor, new + anchor)
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('✔ tests/detainees-form.test.ts: اختبار الإحالة المستقبلية')
