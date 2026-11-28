// يبني نسخة الموظف الجاهزة: dist/MaintenanceOffice/ (و dist/MaintenanceOffice.zip مع --zip)
// الناتج لا يحتاج Node ولا خادمًا: يُفتح Index.html مباشرة في Chrome أو Edge.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const src = path.join(root, 'src');
const out = path.join(root, 'dist', 'MaintenanceOffice');
const crlf = (s) => '﻿' + s.replace(/\r?\n/g, '\r\n');

fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'app', 'lib'), { recursive: true });
fs.mkdirSync(path.join(out, 'data'), { recursive: true });

fs.copyFileSync(path.join(src, 'Index.html'), path.join(out, 'Index.html'));
for (const f of ['app.css', 'core.js', 'app.js', 'demo-data.js']) fs.copyFileSync(path.join(src, f), path.join(out, 'app', f));
fs.cpSync(path.join(src, 'fonts'), path.join(out, 'app', 'fonts'), { recursive: true });
const excel = path.join(root, 'node_modules', 'exceljs', 'dist');
fs.copyFileSync(path.join(excel, 'exceljs.min.js'), path.join(out, 'app', 'lib', 'exceljs.min.js'));
fs.copyFileSync(path.join(excel, 'LICENSE'), path.join(out, 'app', 'lib', 'exceljs-LICENSE.txt'));

fs.writeFileSync(path.join(out, 'data', 'README.txt'), crlf(fs.readFileSync(path.join(src, 'data-README.txt'), 'utf8')));
fs.writeFileSync(path.join(out, 'READ-ME-FIRST.txt'), crlf(fs.readFileSync(path.join(src, 'READ-ME-FIRST.txt'), 'utf8')));

// تحقق: لا روابط خارجية في نسخة الموظف
for (const f of ['Index.html', 'app/app.css', 'app/app.js', 'app/core.js', 'app/demo-data.js']) {
  const text = fs.readFileSync(path.join(out, f), 'utf8');
  const ext = text.match(/(?:src|href)\s*=\s*["']https?:|url\(\s*["']?https?:|@import/gi);
  if (ext) throw new Error('رابط خارجي في ' + f + ': ' + ext.join(', '));
}

if (process.argv.includes('--zip')) {
  execFileSync('zip', ['-r', '-X', '-q', 'MaintenanceOffice.zip', 'MaintenanceOffice', '-x', '*.DS_Store'], { cwd: path.join(root, 'dist') });
  console.log('dist/MaintenanceOffice.zip');
}
console.log('تم البناء: ' + path.relative(root, out));
