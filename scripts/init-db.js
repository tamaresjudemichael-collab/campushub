const { spawnSync } = require('child_process');
const path = require('path');

const setupScripts = [
  'setup-auth.js',
  'setup-people.js',
  'setup-academic.js',
  'setup-phase5.js',
  'setup-phase6.js',
  'setup-phase9.js',
  'setup-phase10.js'
];

for (const script of setupScripts) {
  const result = spawnSync(process.execPath, [path.join(__dirname, script)], { stdio: 'inherit', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
