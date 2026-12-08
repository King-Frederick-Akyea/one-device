// One-time setup after the accounts exist:
//   node scripts/configure.js --relay https://one-device.<you>.workers.dev --repo <github-user>/one-device
const fs = require('fs'); const path = require('path');
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const root = path.join(__dirname, '..');
const cfgPath = path.join(root, 'src', 'config.json');
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
if (arg('relay')) cfg.relayUrl = arg('relay').replace(/\/$/, '');
if (arg('repo')) cfg.repo = arg('repo');
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
if (cfg.repo) {
  const [owner, repo] = cfg.repo.split('/');
  const pkgPath = path.join(root, 'package.json'); const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkg.build.publish = [{ provider: 'github', owner, repo, releaseType: 'release' }];
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  const dl = path.join(root, 'src', 'web', 'download.js');
  fs.writeFileSync(dl, fs.readFileSync(dl, 'utf8').replace(/const REPO = '.*?';/, `const REPO = '${cfg.repo}';`));
}
console.log('configured', cfg);
