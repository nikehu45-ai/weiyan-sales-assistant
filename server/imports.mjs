import path from 'node:path';
import { Worker } from 'node:worker_threads';
export function parseDocumentIsolated(name, base64) {
  if (typeof base64 !== 'string' || base64.length > 15_000_000) return Promise.reject(new Error('文件过大'));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./import-worker.mjs', import.meta.url), { workerData: { name, base64 }, resourceLimits: { maxOldGenerationSizeMb: 300 } });
    const timer = setTimeout(() => { worker.terminate(); reject(new Error('资料解析超时，请拆分文件或转成文字')); }, 25000);
    worker.once('message', value => { clearTimeout(timer); worker.terminate(); value.error ? reject(new Error(value.error)) : resolve(value.text); });
    worker.once('error', () => { clearTimeout(timer); reject(new Error('资料解析进程失败，请改用文字导入')); });
    worker.once('exit', code => { clearTimeout(timer); if (code !== 0) reject(new Error('资料解析进程已停止')); });
  });
}
export async function parseDocument(name, base64) {
  if (typeof name !== 'string' || name.length > 180 || typeof base64 !== 'string' || base64.length > 15_000_000)
    throw new Error('文件过大或格式无效，单个文件最多 10 MB');
  const data = Buffer.from(base64, 'base64');
  if (!data.length || data.length > 10_000_000) throw new Error('文件为空或超过 10 MB');
  const extension = path.extname(name).toLowerCase();
  let text = '';
  if (['.txt', '.md', '.csv', '.tsv'].includes(extension)) {
    text = data.toString('utf8').replace(/^\uFEFF/, '');
    if (text.includes('\uFFFD')) throw new Error('文本编码无法识别，请另存为 UTF-8 后导入');
  } else if (extension === '.docx') {
    const { default: mammoth } = await import('mammoth');
    const result = await mammoth.extractRawText({ buffer: data }); text = result.value;
  } else if (extension === '.xlsx') {
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(data);
    const lines = [];
    workbook.eachSheet(sheet => {
      lines.push(`工作表：${sheet.name}`);
      sheet.eachRow((row, rowNumber) => {
        const values = []; row.eachCell({ includeEmpty: true }, cell => values.push(cell.text));
        lines.push(`第${rowNumber}行：${values.join(' | ')}`);
      });
    }); text = lines.join('\n');
  } else if (extension === '.pdf') {
    const { PDFParse } = await import('pdf-parse');
    const parser = new PDFParse({ data });
    try { const result = await parser.getText(); text = result.text; }
    finally { await parser.destroy(); }
  } else throw new Error('支持 TXT、Markdown、CSV、TSV、DOCX、XLSX 和含文字的 PDF。图片或扫描件请先转成文字。');
  text = text.replace(/\u0000/g, '').trim();
  if (text.length < 3) throw new Error('没有提取到可用文字，扫描 PDF 请先转成文字');
  if (text.length > 200_000) throw new Error('提取文字超过 20 万字，请拆分资料后导入');
  return text;
}

export function candidateRules(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const found = [];
  for (const line of lines) {
    if (line.length > 350) continue;
    let type;
    if (/(?:[￥¥]\s*\d|\d[\d,.]*\s*(?:元|万元))/.test(line)) type = 'price';
    else if (/不(?:保证|承诺)|不能承诺|不支持退款|退款条件|不得|禁止/.test(line)) type = 'boundary';
    else if (/交付|包含|服务内容|实施|交货|服务范围/.test(line)) type = 'delivery';
    else if (/优惠|折扣|赠送|特价/.test(line)) type = 'discount';
    if (type && !found.some(rule => rule.value === line)) found.push({ type, key: type === 'price' ? '报价' : type === 'boundary' ? '承诺边界' : type === 'delivery' ? '交付范围' : '优惠条件', value: line });
    if (found.length >= 16) break;
  }
  return found;
}
