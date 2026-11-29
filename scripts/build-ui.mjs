import { readFileSync, writeFileSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const source = join('design', '微言-品牌配色-离线交互体验.html');
const original = readFileSync(source, 'utf8');
const marker = '</script></body></html>';
if (!original.trimEnd().endsWith(marker)) throw new Error('界面文件结构变化，请核对后重新接入');

const bridges = ['prototype-bridge.js', 'startup-bridge.js', 'ai-bridge.js', 'layout-bridge.js', 'ux-bridge.js'];
const csp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; object-src 'none'; " +
  "base-uri 'none'; frame-src 'none'";
rmSync('dist', { recursive: true, force: true });
mkdirSync(join('dist', 'model-icons'), { recursive: true });
const html = original.replace('<head>', `<head>\n<meta http-equiv="Content-Security-Policy" content="${csp}">`)
  .replace(marker, `</script>${bridges.map(name => `<script src="./${name}"></script>`).join('')}</body></html>`);
writeFileSync(join('dist', 'index.html'), html);
for (const name of [...bridges, 'desktop-layout.css', 'ux.css']) copyFileSync(join('src', name), join('dist', name));
for (const name of ['deepseek.svg', 'qwen.svg']) copyFileSync(join('src', 'model-icons', name), join('dist', 'model-icons', name));
console.log('界面已构建到 dist/');
