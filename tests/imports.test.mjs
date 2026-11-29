import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDocument, parseDocumentIsolated, candidateRules } from '../server/imports.mjs';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
test('UTF-8 text import and candidate extraction preserve units and boundaries', async () => {
  const text = '基础服务每月5000元\n包含日常运营\n不保证销售额';
  assert.equal(await parseDocumentIsolated('测试.txt', Buffer.from(text).toString('base64')), text);
  const rules = candidateRules(text); assert.equal(rules[0].value, '基础服务每月5000元'); assert.equal(rules[2].type, 'boundary');
});
test('XLSX retains worksheet and row/column pairing without evaluating formulas', async () => {
  const workbook = new ExcelJS.Workbook(); const sheet = workbook.addWorksheet('套餐');
  sheet.addRow(['产品', '价格']); sheet.addRow(['基础', '每月5000元']);
  const result = await parseDocument('报价.xlsx', Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64'));
  assert.match(result, /工作表：套餐/); assert.match(result, /基础 \| 每月5000元/);
});
test('DOCX paragraphs are extracted as editable local text', async () => {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>服务包含培训</w:t></w:r></w:p></w:body></w:document>');
  const data = await zip.generateAsync({ type: 'nodebuffer' });
  assert.equal(await parseDocument('服务.docx', data.toString('base64')), '服务包含培训');
});
test('PDF text pages extract through actual parser', async () => {
  const stream = 'BT /F1 12 Tf 50 700 Td (Hello service rules) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  objects.forEach((o, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf); pdf += 'xref\n0 6\n0000000000 65535 f \n';
  for (const offset of offsets.slice(1)) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const result = await parseDocument('rules.pdf', Buffer.from(pdf).toString('base64')); assert.match(result, /Hello service rules/);
});
test('unsupported images and oversized/invalid texts fail clearly', async () => {
  await assert.rejects(parseDocument('截图.png', Buffer.from('not an image').toString('base64')), /支持/);
  await assert.rejects(parseDocument('空.txt', Buffer.from('\x00').toString('base64')), /没有提取/);
  await assert.rejects(parseDocument('过大.txt', 'x'.repeat(15_000_001)), /过大/);
});
