// اختبارات المنطق والحفظ: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const MO = require('../src/core.js');
const { NodeDir } = require('./node-dir.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mo-'));
let clock = Date.parse('2026-11-20T09:00:00Z');
const now = () => new Date(clock);
const at = (riyadh) => { clock = Date.parse(MO.fromRiyadhInput(riyadh)); };

async function seedLists(store) {
  await store.transact((d) => {
    const iso = now().toISOString();
    const br = MO.upsertListItem(d, 'brands', { name: 'علامة أ' }, iso);
    MO.upsertListItem(d, 'branches', { name: 'فرع الملقا', regionId: 'r-riyadh', brandId: br.id }, iso);
    MO.upsertListItem(d, 'equipment', { name: 'ثلاجة عرض', categoryId: 'c-cooling' }, iso);
  });
  const d = store.data;
  return { branchId: d.lists.branches[0].id, brandId: d.lists.brands[0].id, equipmentId: d.lists.equipment[0].id };
}
function base(ids, extra) {
  return { regionId: 'r-riyadh', branchId: ids.branchId, brandId: ids.brandId, categoryId: 'c-cooling', equipmentId: ids.equipmentId,
    description: 'تسرب مياه', priority: 'عادية', status: 'جديد', reportedAt: '2026-11-18T08:30', ...extra };
}
const save = (store, input, files = []) => store.transact((d) => MO.applyTicketSave(d, input, { now: now() }), files);

test('الوقت بتوقيت الرياض', () => {
  assert.equal(MO.fromRiyadhInput('2026-11-28T00:30'), '2026-11-27T21:30:00.000Z');
  assert.equal(MO.riyadhInput('2026-11-27T21:30:00.000Z'), '2026-11-28T00:30');
  assert.equal(MO.riyadhDate('2026-11-27T21:30:00.000Z'), '2026-11-28');
  assert.equal(MO.fromRiyadhInput('2026-02-30T10:00'), null);
  assert.equal(MO.addDays('2026-11-28', -6), '2026-11-22');
  assert.equal(MO.excelDate('2026-11-27T21:30:00.000Z').toISOString(), '2026-11-28T00:30:00.000Z');
});

test('أول تشغيل ينشئ ملفًا فارغًا، والملف التالف يوقف الكتابة ولا يُستبدل', async () => {
  const dir = tmp();
  const s = new MO.FolderStore(new NodeDir(dir), { now });
  await s.open();
  assert.equal(s.created, true);
  assert.equal(s.data.tickets.length, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'maintenance.json'), 'utf8')).version, 1);
  fs.writeFileSync(path.join(dir, 'maintenance.json'), '{ تالف', 'utf8');
  const s2 = new MO.FolderStore(new NodeDir(dir), { now });
  await assert.rejects(() => s2.open(), /تالف/);
  await assert.rejects(() => s2.transact((d) => d), /الحفظ موقوف/);
  assert.equal(fs.readFileSync(path.join(dir, 'maintenance.json'), 'utf8'), '{ تالف');
});

test('ملف رئيسي مفقود مع وجود صور لا يُنشأ فوقه ملف فارغ', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'uploads'));
  fs.writeFileSync(path.join(dir, 'uploads', 'a.png'), PNG);
  const s = new MO.FolderStore(new NodeDir(dir), { now });
  await assert.rejects(() => s.open(), /مفقود/);
  assert.equal(fs.existsSync(path.join(dir, 'maintenance.json')), false);
});

test('السيناريو الكامل: بلاغ سابق مع صورة، إعادة فتح، جدولة، إغلاق، تقرير، ونقل المجلد', async () => {
  const dir = tmp();
  at('2026-11-20T10:00');
  let s = new MO.FolderStore(new NodeDir(dir), { now });
  await s.open();
  const ids = await seedLists(s);
  const att = { id: 'a1', path: 'uploads/a1.png', name: 'صورة.png', type: 'image/png', size: PNG.length };
  const { ticket } = await save(s, { ...base(ids), addAttachments: [att] }, [{ path: att.path, blob: PNG }]);
  assert.match(ticket.id, /^M-2026-0001$/);
  assert.equal(ticket.cost, null);

  // إعادة تشغيل
  s = new MO.FolderStore(new NodeDir(dir), { now });
  await s.open();
  const t1 = s.data.tickets[0];
  assert.equal(t1.reportedAt, '2026-11-18T05:30:00.000Z');
  assert.equal((await s.readAttachment(t1.attachments[0].path)).size, PNG.length);
  assert.equal(t1.attachments[0].ticketId, t1.id);

  at('2026-11-21T09:00');
  await save(s, { ...base(ids), id: t1.id, baseUpdatedAt: t1.updatedAt, status: 'مجدول', dueAt: '2026-11-22T10:00' });
  at('2026-11-23T12:00');
  const t2 = s.data.tickets[0];
  await save(s, { ...base(ids), id: t1.id, baseUpdatedAt: t2.updatedAt, status: 'تم الإنجاز', closedAt: '2026-11-22T15:00', cost: '0' });
  const t3 = s.data.tickets[0];
  assert.equal(t3.cost, 0);
  assert.equal(t3.closedAt, MO.fromRiyadhInput('2026-11-22T15:00'));
  assert.deepEqual(s.data.history.map((e) => e.to), ['جديد', 'مجدول', 'تم الإنجاز']);

  const wk = MO.buildReport(s.data, { start: '2026-11-16', end: '2026-11-22' }, now());
  assert.equal(wk.fresh.length, 1); assert.equal(wk.done.length, 1); assert.equal(wk.remaining.length, 0);
  assert.equal(wk.costTotal, 0); assert.equal(wk.costCount, 1); assert.equal(wk.costMissing.length, 0);
  const before = MO.buildReport(s.data, { start: '2026-11-09', end: '2026-11-15' }, now());
  assert.equal(before.fresh.length + before.done.length + before.remaining.length, 0);
  const after = MO.buildReport(s.data, { start: '2026-11-23', end: '2026-11-29' }, now());
  assert.equal(after.opening.length, 0); assert.equal(after.done.length, 0);

  // نقل المجلد كاملًا إلى مكان آخر
  const moved = tmp();
  fs.cpSync(dir, moved, { recursive: true });
  const s3 = new MO.FolderStore(new NodeDir(moved), { now });
  await s3.open();
  assert.equal(s3.missingFiles.length, 0);
  assert.equal((await s3.readAttachment(s3.data.tickets[0].attachments[0].path)).size, PNG.length);
});

test('التقرير: إلغاء، إعادة فتح، تكلفة غير مدخلة، رصيد متوازن', async () => {
  at('2026-11-10T09:00');
  const s = new MO.FolderStore(new MO.MemDir(), { now });
  await s.open();
  const ids = await seedLists(s);
  const A = (await save(s, base(ids, { reportedAt: '2026-11-10T08:00' }))).ticket.id; // مفتوح قبل الفترة
  at('2026-11-17T10:00');
  const B = (await save(s, base(ids, { reportedAt: '2026-11-17T09:00' }))).ticket.id;
  at('2026-11-18T10:00');
  await save(s, { ...base(ids, { reportedAt: '2026-11-17T09:00' }), id: B, baseUpdatedAt: s.data.tickets[1].updatedAt, status: 'ملغي' });
  at('2026-11-18T11:00');
  await save(s, { ...base(ids, { reportedAt: '2026-11-10T08:00' }), id: A, baseUpdatedAt: s.data.tickets[0].updatedAt, status: 'تم الإنجاز' });
  at('2026-11-19T11:00');
  await save(s, { ...base(ids, { reportedAt: '2026-11-10T08:00' }), id: A, baseUpdatedAt: s.data.tickets[0].updatedAt, status: 'قيد التنفيذ' }); // أعيد فتحه
  at('2026-11-20T11:00');
  const C = (await save(s, base(ids, { reportedAt: '2026-11-19T09:00', status: 'بانتظار إجراء', waitingId: 'w-approval', cost: '1500', dueAt: '2026-11-19T12:00' }))).ticket.id;
  at('2026-11-24T08:00');
  const r = MO.buildReport(s.data, { start: '2026-11-16', end: '2026-11-22' }, now());
  assert.equal(r.opening.length, 1);
  assert.equal(r.fresh.length, 2);
  assert.equal(r.done.length, 1);
  assert.equal(r.cancelled.length, 1);
  assert.equal(r.reopened.length, 1);
  assert.equal(r.remaining.length, 2);
  assert.ok(r.balanced);
  assert.equal(r.costMissing.length, 1); // A أُنجز بلا تكلفة
  assert.equal(r.costCount, 0);
  assert.deepEqual(r.decisions.map((t) => t.id), [C]);
  assert.deepEqual(r.overdueNow.map((t) => t.id), [C]);
  const prev = MO.buildReport(s.data, { start: '2026-11-09', end: '2026-11-15' }, now());
  assert.equal(prev.remaining.length, 1); // A مفتوح في نهايتها رغم إغلاقه لاحقًا
  assert.equal(MO.buildReport(s.data, { start: '2026-11-16', end: '2026-11-22', branchId: 'none' }, now()).fresh.length, 0);
});

test('التحقق: حقول مطلوبة، سبب الانتظار، المستقبل، التكلفة', async () => {
  const s = new MO.FolderStore(new MO.MemDir(), { now });
  await s.open();
  const e = MO.validateTicketInput(s.data, { priority: 'عادية', status: 'بانتظار إجراء', reportedAt: '2099-01-01T10:00', cost: '-3' }, now());
  assert.ok(e.regionId && e.branchId && e.equipmentId && e.description && e.waitingId && e.reportedAt && e.cost);
  assert.equal(MO.parseCost('').value, null);
  assert.equal(MO.parseCost('٢٥٠٫٥').value, 250.5);
  assert.equal(MO.parseCost('0').value, 0);
});

test('القوائم: منع التكرار مع اختلاف الهمزات والمسافات، والتعطيل يبقي الاسم للبلاغات القديمة', async () => {
  const s = new MO.FolderStore(new MO.MemDir(), { now });
  await s.open();
  const ids = await seedLists(s);
  await assert.rejects(() => s.transact((d) => MO.upsertListItem(d, 'branches', { name: ' فرع  الملقا ', regionId: 'r-riyadh' }, 'x')), /موجود مسبقًا/);
  await s.transact((d) => MO.upsertListItem(d, 'branches', { name: 'فرع الملقا', regionId: 'r-new-none-test' === 'x' ? '' : 'r-riyadh', id: ids.branchId, active: false, brandId: ids.brandId }, now().toISOString()));
  assert.equal(MO.itemName(s.data, 'branches', ids.branchId), 'فرع الملقا');
  assert.equal(s.data.lists.branches[0].active, false);
  await assert.rejects(() => s.transact((d) => MO.upsertListItem(d, 'regions', { name: 'الرياض' }, 'x')), /موجود/);
});

test('عناصر جديدة من النموذج تُنشأ داخل نفس معاملة الحفظ', async () => {
  const s = new MO.FolderStore(new MO.MemDir(), { now });
  await s.open();
  const { ticket } = await save(s, { regionId: 'new:1', branchId: 'new:2', equipmentId: 'new:3', categoryId: 'c-kitchen', description: 'لا يعمل', priority: 'حرجة', status: 'جديد', reportedAt: '2026-11-19T10:00',
    pendingItems: [{ tempId: 'new:1', kind: 'regions', name: 'الشرقية' }, { tempId: 'new:2', kind: 'branches', name: 'فرع الخبر', parentId: 'new:1' }, { tempId: 'new:3', kind: 'equipment', name: 'فرن', parentId: 'c-kitchen' }] });
  assert.equal(MO.itemName(s.data, 'branches', ticket.branchId), 'فرع الخبر');
  assert.equal(MO.listItem(s.data, 'branches', ticket.branchId).regionId, ticket.regionId);
});

test('حفظ متزامن من نسختين (تبويبين) لا يُسقط بلاغًا، وتعديل بلاغ قديم يُرفض', async () => {
  const dir = tmp();
  const a = new MO.FolderStore(new NodeDir(dir), { now });
  await a.open();
  const ids = await seedLists(a);
  const b = new MO.FolderStore(new NodeDir(dir), { now });
  await b.open();
  // بلا قفل مشترك بين النسختين: كل معاملة تعيد قراءة القرص
  await save(a, base(ids));
  await save(b, base(ids, { description: 'من التبويب الثاني' }));
  const c = new MO.FolderStore(new NodeDir(dir), { now });
  await c.open();
  assert.deepEqual(c.data.tickets.map((t) => t.id), ['M-2026-0001', 'M-2026-0002']);
  const stale = a.data.tickets[0];
  await save(b, { ...base(ids), id: stale.id, baseUpdatedAt: stale.updatedAt, status: 'مجدول' });
  await assert.rejects(() => save(a, { ...base(ids), id: stale.id, baseUpdatedAt: stale.updatedAt, status: 'ملغي' }), /عُدّل هذا البلاغ/);
  // حفظان بسرعة من نفس النسخة مع قفل تسلسلي
  let chain = Promise.resolve();
  const s = new MO.FolderStore(new NodeDir(dir), { now, lock: (fn) => (chain = chain.then(fn, fn)) });
  await s.open();
  await Promise.all([save(s, base(ids)), save(s, base(ids))]);
  await c.open();
  assert.equal(c.data.tickets.length, 4);
  assert.equal(new Set(c.data.tickets.map((t) => t.id)).size, 4);
});

test('فشل الكتابة ينظف صور المحاولة ويبقي آخر بيانات سليمة، ثم الاستعادة من النسخة الاحتياطية', async () => {
  const dir = tmp();
  const s = new MO.FolderStore(new NodeDir(dir), { now });
  await s.open();
  const ids = await seedLists(s);
  await save(s, base(ids));
  const good = fs.readFileSync(path.join(dir, 'maintenance.json'), 'utf8');
  s.hooks.beforeMain = () => { throw new Error('القرص ممتلئ'); };
  const att = { id: 'z', path: 'uploads/z.png', name: 'z.png', type: 'image/png', size: PNG.length };
  await assert.rejects(() => save(s, { ...base(ids), addAttachments: [att] }, [{ path: att.path, blob: PNG }]), /فشل الحفظ/);
  assert.equal(fs.existsSync(path.join(dir, 'uploads', 'z.png')), false);
  assert.equal(fs.readFileSync(path.join(dir, 'maintenance.json'), 'utf8'), good);
  assert.equal(s.data.tickets.length, 1);
  s.hooks = {};

  // ملف تالف ← استعادة من maintenance.backup.json
  await save(s, base(ids));
  fs.writeFileSync(path.join(dir, 'maintenance.json'), 'xx');
  const r = new MO.FolderStore(new NodeDir(dir), { now });
  await assert.rejects(() => r.open());
  const used = await r.restoreLatestBackup();
  assert.equal(used, 'maintenance.backup.json');
  assert.equal(r.data.tickets.length, 1);
  assert.ok(fs.readdirSync(path.join(dir, 'backups')).some((n) => n.startsWith('damaged-')));
});

test('فحص نوع الصورة من محتواها', async () => {
  assert.equal(MO.sniffImage(PNG).ext, 'png');
  assert.equal(MO.sniffImage(Buffer.from('%PDF-1.4')), null);
  await assert.rejects(() => MO.checkImage(new Blob(['hello'], { type: 'image/png' })), /ليس صورة/);
  const ok = await MO.checkImage(Object.assign(new Blob([PNG]), { name: 'a.png' }));
  assert.equal(ok.type, 'image/png');
});

test('الإغلاق في نفس دقيقة آخر تغيير لا يُرفض ولا يسبق الحركة السابقة', async () => {
  const s = new MO.FolderStore(new MO.MemDir(), { now });
  clock = Date.parse('2026-11-25T07:10:20Z');
  await s.open();
  const ids = await seedLists(s);
  const { ticket } = await save(s, base(ids, { reportedAt: '2026-11-25T09:00' }));
  clock += 15000; // 10:10:35
  await save(s, { ...base(ids, { reportedAt: '2026-11-25T09:00' }), id: ticket.id, baseUpdatedAt: s.data.tickets[0].updatedAt, status: 'مجدول' });
  clock += 10000; // 10:10:45 ← وقت الإغلاق المدخل 10:10 (قبل حركة الجدولة بثوانٍ)
  await save(s, { ...base(ids, { reportedAt: '2026-11-25T09:00' }), id: ticket.id, baseUpdatedAt: s.data.tickets[0].updatedAt, status: 'تم الإنجاز', closedAt: MO.riyadhInput(clock) });
  const ev = MO.eventsByTicket(s.data).get(ticket.id);
  assert.deepEqual(ev.map((e) => e.to), ['جديد', 'مجدول', 'تم الإنجاز']);
  assert.equal(MO.statusBefore(s.data.tickets[0], ev, clock + 1), 'تم الإنجاز');
});
