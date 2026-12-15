const { spawnSync } = require('node:child_process');

const args = process.argv.slice(2);
// Enable local role switcher only on `ng serve`; `ng build` folds it to false for dead-code elimination.
args.push('--define', `__DEV_AUTH__=${args[0] === 'serve' ? 'true' : 'false'}`);

const ngBin = require.resolve('@angular/cli/bin/ng.js');
const result = spawnSync(process.execPath, [ngBin, ...args], { stdio: 'inherit' });
if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
