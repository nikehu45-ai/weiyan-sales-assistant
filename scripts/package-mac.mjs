import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status})`);
}

if (process.platform !== 'darwin') throw new Error('macOS packaging requires a Mac');
const release = join(process.cwd(), 'release');
const staging = join(release, `.mac-build-${process.pid}`);
const output = join(staging, 'mac-arm64');
const stable = join(release, 'mac-arm64');
const backup = join(release, `.mac-previous-${process.pid}`);
mkdirSync(release, { recursive: true });
try {
  run('npm', ['run', 'build']);
  run('npx', ['electron-builder', '--mac', '--arm64', '--dir', '-c.mac.identity=null',
    `-c.directories.output=${staging}`]);
  const app = join(output, 'Weiyan.app');
  run('codesign', ['--force', '--deep', '--sign', '-', '--identifier', 'app.weiyan.salesassistant', app]);
  run('codesign', ['--verify', '--deep', '--strict', app]);
  if (existsSync(stable)) renameSync(stable, backup);
  try { renameSync(output, stable); }
  catch (error) { if (existsSync(backup)) renameSync(backup, stable); throw error; }
  if (existsSync(backup)) rmSync(backup, { recursive: true, force: true });
} finally {
  if (existsSync(staging)) rmSync(staging, { recursive: true, force: true });
}
