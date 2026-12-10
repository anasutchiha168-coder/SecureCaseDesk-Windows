'use strict';
// أداة المالك والاختبارات فقط: خارج electron/ فلا تدخل ملف EXE.
const crypto = require('node:crypto');

function generateOwnerKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}
module.exports = { generateOwnerKeyPair };
