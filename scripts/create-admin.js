'use strict';
// Usage: npm run create-admin -- admin@example.com
// The password is read interactively (hidden) or from ADMIN_PASSWORD env.
const readline = require('node:readline');
const { config } = require('../src/config');
const db = require('../src/db');
const { hashPassword, passwordProblems } = require('../src/security');

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = function (s) { if (s.includes(question)) rl.output.write(s); else rl.output.write('*'); };
    rl.question(question, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}

(async () => {
  const email = String(process.argv[2] || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error('İstifadə: npm run create-admin -- admin@example.com');
    process.exit(1);
  }
  const password = process.env.ADMIN_PASSWORD || await askHidden('Şifrə (ən azı 12 simvol, hərf+rəqəm): ');
  const probs = passwordProblems(password);
  if (probs.length) { console.error(probs.join('\n')); process.exit(1); }

  await db.init(config.databasePath);
  const existing = (await db.one('SELECT id FROM admins WHERE email = ?', email));
  if (existing) {
    (await db.run('UPDATE admins SET pass_hash = ? WHERE id = ?', hashPassword(password), existing.id));
    (await db.run('DELETE FROM admin_sessions WHERE admin_id = ?', existing.id));
    console.log(`✔ ${email} üçün şifrə yeniləndi.`);
  } else {
    (await db.run('INSERT INTO admins (email, pass_hash, created_at) VALUES (?, ?, ?)', email, hashPassword(password), db.now()));
    console.log(`✔ Admin yaradıldı: ${email}`);
  }
  await db.close();
})();
