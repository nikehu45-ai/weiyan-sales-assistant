import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
const target = resolve('node_modules/@napi-rs/canvas-win32-x64-msvc');
if (existsSync(join(target, 'package.json')) && JSON.parse(readFileSync(join(target, 'package.json'))).version === '0.1.80') process.exit(0);
if (!process.env.npm_execpath) throw new Error('请通过 npm run package:win 执行准备脚本');
const temp = mkdtempSync(join(tmpdir(), 'huida-canvas-'));
try {
  execFileSync(process.execPath, [process.env.npm_execpath, 'pack', '@napi-rs/canvas-win32-x64-msvc@0.1.80', '--pack-destination', temp, '--silent'], { stdio: 'inherit' });
  mkdirSync(target, { recursive: true });
  execFileSync('tar', ['-xf', join(temp, 'napi-rs-canvas-win32-x64-msvc-0.1.80.tgz'), '--strip-components=1', '-C', target], { stdio: 'inherit' });
} finally { rmSync(temp, { recursive: true, force: true }); }
