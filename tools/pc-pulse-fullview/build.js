/*
 * src.js -> bookmarklet.txt
 *
 *   npx terser src.js -c -m -o min.js && node build.js
 *   node build.js --usercode=XXXX      … 個人用 (bookmarklet.local.txt / git 管理外)
 *
 * min.js が無ければ src.js をそのまま使う。
 */
var fs = require('fs');
var path = require('path');
var dir = __dirname;

var uc = (process.argv.find(function (a) { return a.indexOf('--usercode=') === 0; }) || '').split('=')[1];
var file = fs.existsSync(path.join(dir, 'min.js')) ? 'min.js' : 'src.js';
var code = fs.readFileSync(path.join(dir, file), 'utf8').trim();

var out = 'bookmarklet.txt';
if (uc) {
  if (code.indexOf('__USERCODE__') < 0) { throw new Error('__USERCODE__ が見つからない'); }
  code = code.replace('__USERCODE__', uc);
  out = 'bookmarklet.local.txt';
}

var url = 'javascript:' + encodeURIComponent(code);
fs.writeFileSync(path.join(dir, out), url + '\n');
console.log('source : ' + file + ' (' + code.length + ' bytes)');
console.log('output : ' + out + ' (' + url.length + ' bytes)' + (uc ? '  [usercode 焼き込み済]' : ''));
