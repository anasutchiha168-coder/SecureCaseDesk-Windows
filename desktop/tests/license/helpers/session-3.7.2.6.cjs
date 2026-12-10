'use strict';
const { generateOwnerKeyPair } = require('../../../scripts/lib/owner-keygen.cjs');
// عملية تشغيل حقيقية منفصلة: تُشغَّل ثم تنتهي (= إغلاق البرنامج). التخزين على القرص فقط، فلا حالة تُمرَّر بين العمليات.
// الاستعمال: node session-3.7.2.6.cjs <dir> <nowMs> <action,action,...>
const fs = require('node:fs');
const path = require('node:path');
const { createLicenseService } = require('../../../electron/lib/license-service.cjs');
const S = require('../../../electron/lib/license-owner-signature.cjs');

const [dir, nowArg, actionArg] = process.argv.slice(2);
let t = Number(nowArg);
const ud = path.join(dir, 'ud'); const pd = path.join(dir, 'pd');
fs.mkdirSync(ud, { recursive: true }); fs.mkdirSync(pd, { recursive: true });

// تخزين آمن وهمي يُحفظ في ملف (يحاكي safeStorage الذي يبقى بين الجلسات)
const secFile = path.join(dir, 'secure.json');
const load = () => { try { return JSON.parse(fs.readFileSync(secFile, 'utf8')); } catch { return {}; } };
const secure = {
  info: () => ({ available: true, backend: 'test-file' }),
  get: (k) => { const v = load()[k]; return v === undefined ? null : v; },
  set: (k, v) => { const o = load(); o[k] = v; fs.writeFileSync(secFile, JSON.stringify(o)); },
};

const svc = createLicenseService({
  userDataDir: ud, programDataDir: pd, secure, platform: 'linux', appVersion: '2.2.6',
  now: () => t, getMachineGuid: () => 'guid-3726-AAAAAAAA',
  ownerKeys: () => [{ kid: 'k1', publicKeyPem: generateOwnerKeyPair().publicKeyPem }],
});

(async () => {
  const out = [];
  for (const a of actionArg.split(',').filter(Boolean)) {
    if (a === 'activate') { const r = await svc.gate.activate({ ownerName: 'أنس', confirmed: true }); out.push({ a, outcome: r.outcome }); }
    else if (a === 'refresh') { svc.gate.refresh(); const s = svc.gate.status(); out.push({ a, allowed: s.allowed, reason: s.reason, licenseId: s.licenseId, validUntil: s.validUntil }); }
    else if (a.startsWith('advance:')) { t += Number(a.slice(8)); out.push({ a, now: t }); }
    else if (a === 'flush') out.push({ a, ...svc.flushClock() });
    else if (a === 'peek') out.push({ a, ...svc.peekClock() });
  }
  process.stdout.write(JSON.stringify(out));
})().catch((e) => { process.stderr.write(String(e && e.stack || e)); process.exit(1); });
