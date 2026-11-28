// محاكاة FileSystemDirectoryHandle فوق نظام ملفات Node للاختبار.
// createWritable يكتب إلى ملف مؤقت ثم يستبدل الأصل عند close() مثل Chrome.
const fs = require('node:fs');
const path = require('node:path');

const notFound = () => Object.assign(new Error('not found'), { name: 'NotFoundError' });

class NodeFile {
  constructor(p) { this.kind = 'file'; this.p = p; this.name = path.basename(p); }
  async getFile() {
    if (!fs.existsSync(this.p)) throw notFound();
    const buf = fs.readFileSync(this.p);
    return new File([buf], this.name, { lastModified: fs.statSync(this.p).mtimeMs });
  }
  async createWritable() {
    const tmp = this.p + '.' + process.pid + '.' + Math.random().toString(36).slice(2) + '.crswap';
    const parts = [];
    const target = this.p;
    return {
      async write(d) { parts.push(Buffer.from(d instanceof Blob ? await d.arrayBuffer() : typeof d === 'string' ? Buffer.from(d) : d)); },
      async close() { fs.writeFileSync(tmp, Buffer.concat(parts)); fs.renameSync(tmp, target); },
      async abort() { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); },
    };
  }
}
class NodeDir {
  constructor(p) { this.kind = 'directory'; this.p = p; this.name = path.basename(p); }
  async getDirectoryHandle(n, o = {}) {
    const p = path.join(this.p, n);
    if (!fs.existsSync(p)) { if (!o.create) throw notFound(); fs.mkdirSync(p); }
    return new NodeDir(p);
  }
  async getFileHandle(n, o = {}) {
    const p = path.join(this.p, n);
    if (!fs.existsSync(p)) { if (!o.create) throw notFound(); fs.writeFileSync(p, ''); }
    return new NodeFile(p);
  }
  async removeEntry(n) { const p = path.join(this.p, n); if (!fs.existsSync(p)) throw notFound(); fs.rmSync(p, { recursive: true }); }
  async *keys() { for (const n of fs.readdirSync(this.p)) yield n; }
}
module.exports = { NodeDir };
