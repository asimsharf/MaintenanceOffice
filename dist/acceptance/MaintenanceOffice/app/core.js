/* مكتب الصيانة — المنطق الأساسي: الوقت، البيانات، التحقق، الحفظ في المجلد، التقرير.
 * ملف عادي (ليس module) حتى يعمل من file:// ويُختبر في Node. */
(function (root) {
  'use strict';

  const TZ = 'Asia/Riyadh';
  const RIYADH_OFFSET_MS = 3 * 3600 * 1000; // السعودية لا تطبق التوقيت الصيفي
  const DAY_MS = 86400000;
  const FORMAT = 'maintenance-office';
  const SCHEMA_VERSION = 1;
  const MAIN_FILE = 'maintenance.json';
  const BACKUP_FILE = 'maintenance.backup.json';
  const BACKUP_DIR = 'backups';
  const UPLOADS_DIR = 'uploads';
  const STATUSES = ['جديد', 'مجدول', 'قيد التنفيذ', 'بانتظار إجراء', 'تم الإنجاز', 'ملغي'];
  const TERMINAL = ['تم الإنجاز', 'ملغي'];
  const PRIORITIES = ['حرجة', 'عالية', 'عادية'];
  const WAITING_STATUS = 'بانتظار إجراء';
  const DECISION_WAITING = ['w-approval', 'w-quote'];
  const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
  const MAX_IMAGES_PER_TICKET = 12;

  const LIST_KINDS = {
    regions: { label: 'المناطق', item: 'المنطقة' },
    branches: { label: 'الفروع', item: 'الفرع', parent: 'regions', parentField: 'regionId' },
    brands: { label: 'العلامات التجارية', item: 'العلامة' },
    categories: { label: 'تصنيفات المعدات', item: 'التصنيف' },
    equipment: { label: 'المعدات', item: 'المعدة', parent: 'categories', parentField: 'categoryId' },
    vendors: { label: 'جهات الصيانة', item: 'جهة الصيانة' },
    owners: { label: 'المسؤولون', item: 'المسؤول' },
    waiting: { label: 'أسباب الانتظار', item: 'سبب الانتظار' },
  };
  const TICKET_LIST_FIELDS = {
    regionId: 'regions', branchId: 'branches', brandId: 'brands', categoryId: 'categories',
    equipmentId: 'equipment', vendorId: 'vendors', ownerId: 'owners', waitingId: 'waiting',
  };

  class AppError extends Error {
    constructor(message, code, extra) { super(message); this.code = code || 'error'; Object.assign(this, extra || {}); }
  }

  /* ---------- الوقت: مصدر موحد ---------- */
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  function toMs(v) { return v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v); }
  function riyadhParts(v) {
    const d = new Date(toMs(v) + RIYADH_OFFSET_MS);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes(), ss: d.getUTCSeconds() };
  }
  function riyadhDate(v) { const p = riyadhParts(v); return `${p.y}-${pad(p.m)}-${pad(p.d)}`; }
  function riyadhInput(v) { if (!v) return ''; const p = riyadhParts(v); return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.hh)}:${pad(p.mm)}`; }
  function fromRiyadhInput(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(s || '').trim());
    if (!m) return null;
    const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) - RIYADH_OFFSET_MS;
    if (riyadhInput(ms) !== `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`) return null;
    return new Date(ms).toISOString();
  }
  function dayStartMs(dateStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
    if (!m) return NaN;
    return Date.UTC(+m[1], +m[2] - 1, +m[3]) - RIYADH_OFFSET_MS;
  }
  function addDays(dateStr, n) { return riyadhDate(dayStartMs(dateStr) + n * DAY_MS); }
  /** قيمة تاريخ/وقت لملف Excel: Excel لا يعرف المناطق الزمنية فنكتب وقت الرياض كما يُقرأ. */
  function excelDate(v) { return v ? new Date(toMs(v) + RIYADH_OFFSET_MS) : null; }
  const LOCALE = 'ar-SA-u-ca-gregory-nu-latn';
  const fmtCache = {};
  function fmt(key, opts) { return fmtCache[key] || (fmtCache[key] = new Intl.DateTimeFormat(LOCALE, { timeZone: TZ, ...opts })); }
  function formatDateTime(v) { if (!v) return ''; return fmt('dt', { year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(toMs(v))); }
  function formatDate(v) { if (!v) return ''; return fmt('d', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? dayStartMs(v) + 12 * 3600e3 : toMs(v))); }
  function formatLongDate(v) { return fmt('ld', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(toMs(v))); }
  function formatClock(v) { return fmt('clk', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true }).format(new Date(toMs(v))); }
  function formatMoney(n) { return n == null ? '' : new Intl.NumberFormat('ar-SA-u-nu-latn', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n); }

  /* ---------- أدوات ---------- */
  function uid() {
    const c = root.crypto;
    if (c && c.randomUUID) return c.randomUUID();
    const b = new Uint8Array(16);
    if (c && c.getRandomValues) c.getRandomValues(b); else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  const clone = (v) => JSON.parse(JSON.stringify(v));
  function cleanText(s, max = 4000) { return String(s == null ? '' : s).replace(/\s+$/g, '').replace(/^\s+/g, '').slice(0, max); }
  function normName(s) {
    return String(s || '').normalize('NFKC').replace(/[ً-ٰٟـ]/g, '')
      .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim().toLowerCase();
  }
  function isOpenStatus(s) { return !!s && !TERMINAL.includes(s); }

  /* ---------- البنية الافتراضية ---------- */
  function defaultLists(nowIso) {
    const item = (id, name, extra) => ({ id, name, active: true, createdAt: nowIso, updatedAt: nowIso, ...(extra || {}) });
    return {
      regions: [item('r-riyadh', 'الرياض')],
      branches: [], brands: [],
      categories: [['c-cooling', 'التبريد'], ['c-ac', 'التكييف'], ['c-electric', 'الكهرباء'], ['c-plumbing', 'السباكة'], ['c-kitchen', 'معدات المطبخ']].map(([id, n]) => item(id, n)),
      equipment: [], vendors: [], owners: [],
      waiting: [['w-approval', 'موافقة'], ['w-quote', 'عرض سعر'], ['w-parts', 'قطع غيار'], ['w-branch', 'تأكيد الفرع'], ['w-other', 'أخرى']].map(([id, n]) => item(id, n, { system: true })),
    };
  }
  function emptyData(now = new Date()) {
    const iso = new Date(toMs(now)).toISOString();
    return { format: FORMAT, version: SCHEMA_VERSION, revision: 0, createdAt: iso, savedAt: iso, seq: {}, lists: defaultLists(iso), tickets: [], history: [] };
  }

  /* ---------- التحقق من سلامة الملف ---------- */
  function validateData(data) {
    const bad = (why) => { throw new AppError('ملف البيانات غير سليم: ' + why, 'corrupt'); };
    if (!data || typeof data !== 'object' || Array.isArray(data)) bad('المحتوى ليس كائن بيانات.');
    if (data.format !== FORMAT) bad('الملف لا يخص مكتب الصيانة.');
    if (typeof data.version !== 'number') bad('رقم إصدار البنية مفقود.');
    if (data.version > SCHEMA_VERSION) throw new AppError('ملف البيانات أُنشئ بإصدار أحدث من هذه النسخة. استخدم النسخة الأحدث من التطبيق.', 'newer');
    if (!Number.isInteger(data.revision) || data.revision < 0) bad('رقم المراجعة غير صالح.');
    if (!data.lists || typeof data.lists !== 'object') bad('القوائم المرجعية مفقودة.');
    for (const kind of Object.keys(LIST_KINDS)) {
      if (!Array.isArray(data.lists[kind])) bad('القائمة ' + LIST_KINDS[kind].label + ' مفقودة.');
      const ids = new Set();
      for (const it of data.lists[kind]) {
        if (!it || typeof it.id !== 'string' || typeof it.name !== 'string') bad('عنصر غير صالح في ' + LIST_KINDS[kind].label + '.');
        if (ids.has(it.id)) bad('معرّف مكرر في ' + LIST_KINDS[kind].label + '.');
        ids.add(it.id);
      }
    }
    if (!Array.isArray(data.tickets) || !Array.isArray(data.history)) bad('سجل البلاغات أو سجل الحالات مفقود.');
    const ids = new Set();
    for (const t of data.tickets) {
      if (!t || typeof t.id !== 'string' || !t.id) bad('بلاغ بلا رقم.');
      if (ids.has(t.id)) bad('رقم بلاغ مكرر: ' + t.id);
      ids.add(t.id);
      if (!STATUSES.includes(t.status)) bad('حالة غير معروفة في البلاغ ' + t.id);
      if (isNaN(Date.parse(t.reportedAt))) bad('وقت ورود غير صالح في البلاغ ' + t.id);
      if (!Array.isArray(t.attachments)) bad('قائمة مرفقات مفقودة في البلاغ ' + t.id);
      for (const a of t.attachments) {
        if (!a || typeof a.path !== 'string' || !/^uploads\/[A-Za-z0-9._-]+$/.test(a.path)) bad('مسار مرفق غير صالح في البلاغ ' + t.id);
      }
    }
    for (const e of data.history) {
      if (!e || !ids.has(e.ticketId) || !STATUSES.includes(e.to) || isNaN(Date.parse(e.at))) bad('سجل تغيّر الحالة يحتوي حركة غير صالحة.');
    }
    return data;
  }
  function parseData(text) {
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new AppError('ملف البيانات maintenance.json تالف ولا يمكن قراءته.', 'corrupt'); }
    return validateData(migrate(data));
  }
  function migrate(data) { return data; /* الإصدار 1 هو الأول. أضف تحويلات الإصدارات القادمة هنا. */ }

  /* ---------- القوائم ---------- */
  function listItem(data, kind, id) { return id ? (data.lists[kind] || []).find((x) => x.id === id) || null : null; }
  function itemName(data, kind, id) { const it = listItem(data, kind, id); return it ? it.name : ''; }
  function findDuplicate(data, kind, name, parentId, exceptId) {
    const meta = LIST_KINDS[kind];
    const n = normName(name);
    return data.lists[kind].find((x) => x.id !== exceptId && normName(x.name) === n &&
      (!meta.parentField || (x[meta.parentField] || '') === (parentId || ''))) || null;
  }
  /** إضافة أو تعديل عنصر قائمة. يمنع التكرار ضمن نفس النطاق (الفرع داخل المنطقة، المعدة داخل التصنيف). */
  function upsertListItem(data, kind, input, nowIso) {
    const meta = LIST_KINDS[kind];
    if (!meta) throw new AppError('قائمة غير معروفة.');
    const name = cleanText(input.name, 120).replace(/\s+/g, ' ');
    if (!name) throw new AppError('اكتب اسم ' + meta.item + '.', 'field', { field: 'name' });
    const parentId = meta.parentField ? input[meta.parentField] || '' : '';
    if (kind === 'branches' && !parentId) throw new AppError('اختر منطقة الفرع.', 'field', { field: 'regionId' });
    if (parentId && !listItem(data, meta.parent, parentId)) throw new AppError('العنصر الأب غير موجود.', 'field', { field: meta.parentField });
    if (kind === 'branches' && input.brandId && !listItem(data, 'brands', input.brandId)) throw new AppError('العلامة غير موجودة.', 'field', { field: 'brandId' });
    const dup = findDuplicate(data, kind, name, parentId, input.id);
    if (dup) throw new AppError(`«${dup.name}» موجود مسبقًا في ${meta.label}${dup.active === false ? ' (معطّل، يمكنك تفعيله)' : ''}.`, 'duplicate', { field: 'name', existingId: dup.id });
    let it = input.id ? listItem(data, kind, input.id) : null;
    if (input.id && !it) throw new AppError('العنصر غير موجود. حدّث الصفحة.', 'conflict');
    if (!it) { it = { id: kind.slice(0, 2) + '-' + uid().slice(0, 8), name, active: true, createdAt: nowIso }; data.lists[kind].push(it); }
    it.name = name;
    if (meta.parentField) it[meta.parentField] = parentId || null;
    if (kind === 'branches') it.brandId = input.brandId || null;
    if (typeof input.active === 'boolean') it.active = input.active;
    it.updatedAt = nowIso;
    return it;
  }

  /* ---------- البلاغات ---------- */
  const EDITABLE = ['regionId', 'branchId', 'brandId', 'reporter', 'categoryId', 'equipmentId', 'assetNo', 'description',
    'priority', 'status', 'ownerId', 'vendorId', 'nextAction', 'waitingId', 'actionTaken', 'notes'];

  function parseCost(v) {
    if (v === null || v === undefined) return { value: null };
    const s = String(v).trim().replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[٫,]/g, (c) => (c === '٫' ? '.' : '')).replace(/\s/g, '');
    if (s === '') return { value: null };
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return { error: 'اكتب التكلفة رقمًا موجبًا (حتى خانتين عشريتين)، أو اتركها فارغة إذا لم تُعرف.' };
    const n = Number(s);
    if (n > 10000000) return { error: 'التكلفة أكبر من المتوقع. راجع الرقم.' };
    return { value: n };
  }

  /** تحقق من مدخلات النموذج. يعيد كائن أخطاء لكل حقل. pending: أسماء عناصر جديدة تُضاف من النموذج. */
  function validateTicketInput(data, input, now, existing) {
    const errors = {};
    const nowMs = toMs(now);
    const has = (field) => !!input[field];
    const refOk = (field) => !input[field] || String(input[field]).startsWith('new:') || listItem(data, TICKET_LIST_FIELDS[field], input[field]);
    if (!has('regionId')) errors.regionId = 'اختر المنطقة.';
    if (!has('branchId')) errors.branchId = 'اختر الفرع.';
    if (!has('equipmentId')) errors.equipmentId = 'اختر المعدة.';
    if (!cleanText(input.description)) errors.description = 'اكتب وصف العطل كما ورد في الرسالة.';
    for (const f of Object.keys(TICKET_LIST_FIELDS)) if (!errors[f] && !refOk(f)) errors[f] = 'الخيار غير موجود في القائمة.';
    const reported = fromRiyadhInput(input.reportedAt);
    if (!reported) errors.reportedAt = 'حدد تاريخ ووقت ورود البلاغ.';
    else if (toMs(reported) > nowMs + 5 * 60000) errors.reportedAt = 'وقت ورود البلاغ لا يمكن أن يكون في المستقبل.';
    if (!PRIORITIES.includes(input.priority)) errors.priority = 'اختر الأولوية.';
    if (!STATUSES.includes(input.status)) errors.status = 'اختر الحالة.';
    if (input.status === WAITING_STATUS && !input.waitingId) errors.waitingId = 'حدد سبب الانتظار.';
    if (input.dueAt && !fromRiyadhInput(input.dueAt)) errors.dueAt = 'موعد المتابعة غير صالح.';
    const cost = parseCost(input.cost);
    if (cost.error) errors.cost = cost.error;
    if (TERMINAL.includes(input.status) && input.closedAt) {
      const c = fromRiyadhInput(input.closedAt);
      if (!c) errors.closedAt = 'وقت الإغلاق غير صالح.';
      else if (toMs(c) > nowMs + 5 * 60000) errors.closedAt = 'وقت الإغلاق لا يمكن أن يكون في المستقبل.';
      else if (reported && toMs(c) < toMs(reported)) errors.closedAt = 'وقت الإغلاق يجب أن يكون بعد وقت ورود البلاغ.';
    }
    if (existing) {
      const ev = (data.history || []).filter((e) => e.ticketId === existing.id && e.from !== null);
      const sameTerminal = TERMINAL.includes(input.status) && existing.status === input.status;
      const editing = sameTerminal ? ev.filter((e) => e.to === input.status).sort((a, b) => toMs(a.recordedAt) - toMs(b.recordedAt)).pop() : null;
      const others = ev.filter((e) => e !== editing);
      if (reported && !errors.reportedAt && others.some((e) => toMs(e.at) < toMs(reported))) errors.reportedAt = 'وقت الورود بعد تغيير مسجّل لحالة البلاغ. راجع الوقت.';
      if (TERMINAL.includes(input.status) && !errors.closedAt) {
        const c = input.closedAt ? fromRiyadhInput(input.closedAt) : sameTerminal ? existing.closedAt : new Date(nowMs).toISOString();
        if (c && others.some((e) => toMs(e.at) > toMs(c) + 59999)) errors.closedAt = 'وقت الإغلاق قبل آخر تغيير مسجّل لحالة البلاغ. اختر وقتًا بعده.';
      }
    }
    return errors;
  }

  function nextTicketId(data, nowIso) {
    const year = riyadhParts(nowIso).y;
    data.seq = data.seq || {};
    let n = data.seq[year] || 0;
    const ids = new Set(data.tickets.map((t) => t.id));
    let id;
    do { n += 1; id = `M-${year}-${pad(n, 4)}`; } while (ids.has(id));
    data.seq[year] = n;
    return id;
  }

  function strictlyAfter(prevIso, nowIso) {
    return prevIso && toMs(nowIso) <= toMs(prevIso) ? new Date(toMs(prevIso) + 1).toISOString() : nowIso;
  }

  /**
   * تطبيق حفظ بلاغ على نسخة البيانات (تُستدعى داخل معاملة الحفظ على أحدث نسخة من القرص).
   * input.baseUpdatedAt: آخر تعديل كان ظاهرًا عند فتح البلاغ، لاكتشاف التعديل من تبويب آخر.
   * input.pendingItems: [{tempId:'new:...', kind, name, parentTemp/parentId}] عناصر قوائم جديدة من النموذج.
   */
  function applyTicketSave(data, input, ctx) {
    const nowIso = new Date(toMs(ctx.now)).toISOString();
    const existing = input.id ? data.tickets.find((t) => t.id === input.id) : null;
    if (input.id && !existing) throw new AppError('البلاغ غير موجود في الملف. ربما حُذف أو استُعيدت نسخة أقدم.', 'conflict');
    if (existing && existing.updatedAt !== input.baseUpdatedAt) {
      throw new AppError('عُدّل هذا البلاغ من نافذة أو جهاز آخر بعد فتحه. لم يُحفظ شيء. انسخ تعديلاتك، ثم أعد فتح البلاغ.', 'conflict');
    }
    // إنشاء عناصر القوائم الجديدة (مع إعادة استخدام المطابق إن وُجد)
    const tempMap = {};
    const order = ['regions', 'brands', 'categories', 'vendors', 'owners', 'branches', 'equipment'];
    const pending = (input.pendingItems || []).slice().sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    for (const p of pending) {
      const meta = LIST_KINDS[p.kind];
      if (!meta || p.kind === 'waiting') continue;
      let parentId = p.parentId || '';
      if (parentId.startsWith('new:')) parentId = tempMap[parentId] || '';
      const brandId = p.brandId && p.brandId.startsWith('new:') ? tempMap[p.brandId] : p.brandId;
      const dup = findDuplicate(data, p.kind, p.name, parentId);
      tempMap[p.tempId] = dup ? dup.id : upsertListItem(data, p.kind, { name: p.name, [meta.parentField || '_']: parentId, brandId }, nowIso).id;
    }
    const f = { ...input };
    for (const k of Object.keys(TICKET_LIST_FIELDS)) if (f[k] && String(f[k]).startsWith('new:')) f[k] = tempMap[f[k]] || '';

    const errors = validateTicketInput(data, f, ctx.now, existing);
    if (Object.keys(errors).length) throw new AppError('راجع الحقول المظللة.', 'validation', { errors });

    const t = existing || { id: nextTicketId(data, nowIso), createdAt: nowIso, attachments: [] };
    const prevStatus = existing ? existing.status : null;
    const prevClosedAt = existing ? existing.closedAt : null;
    for (const k of EDITABLE) t[k] = typeof f[k] === 'string' ? cleanText(f[k], k === 'description' || k === 'notes' || k === 'actionTaken' ? 4000 : 300) || null : f[k] || null;
    t.waitingId = t.status === WAITING_STATUS ? t.waitingId : null;
    t.reportedAt = fromRiyadhInput(f.reportedAt);
    t.dueAt = f.dueAt ? fromRiyadhInput(f.dueAt) : null;
    t.cost = parseCost(f.cost).value;
    const terminal = TERMINAL.includes(t.status);
    if (terminal) {
      const given = f.closedAt ? fromRiyadhInput(f.closedAt) : null;
      t.closedAt = given || (prevStatus === t.status && prevClosedAt) || nowIso;
      if (toMs(t.closedAt) < toMs(t.reportedAt)) t.closedAt = t.reportedAt;
    } else t.closedAt = null;

    // المرفقات
    const removeIds = new Set(input.removeAttachments || []);
    const removed = t.attachments.filter((a) => removeIds.has(a.id));
    t.attachments = t.attachments.filter((a) => !removeIds.has(a.id))
      .concat((input.addAttachments || []).map((a) => ({ ...a, ticketId: t.id, addedAt: nowIso })));
    if (t.attachments.length > MAX_IMAGES_PER_TICKET) throw new AppError(`الحد الأقصى ${MAX_IMAGES_PER_TICKET} صورة للبلاغ.`, 'validation', { errors: { attachments: 'عدد الصور كبير.' } });

    // سجل تغيّر الحالة
    const events = data.history.filter((e) => e.ticketId === t.id);
    if (!existing) {
      data.history.push({ id: uid(), ticketId: t.id, from: null, to: terminal ? 'جديد' : t.status, at: t.reportedAt, recordedAt: nowIso });
      if (terminal) data.history.push({ id: uid(), ticketId: t.id, from: 'جديد', to: t.status, at: t.closedAt, recordedAt: nowIso });
    } else {
      const created = events.find((e) => e.from === null);
      if (created) created.at = t.reportedAt;
      // الوقت المدخل بدقة الدقيقة: لا نسمح لحركة الإغلاق أن تسبق آخر حركة مسجلة
      const keepEv = terminal && prevStatus === t.status ? events.filter((e) => e.to === t.status && e.from !== null).sort((a, b) => toMs(a.recordedAt) - toMs(b.recordedAt)).pop() : null;
      const lastAt = Math.max(-Infinity, ...events.filter((e) => e !== keepEv).map((e) => toMs(e.at)));
      if (terminal && toMs(t.closedAt) < lastAt) t.closedAt = new Date(lastAt).toISOString();
      if (prevStatus !== t.status) {
        const at = terminal ? t.closedAt : new Date(Math.max(toMs(nowIso), lastAt)).toISOString();
        data.history.push({ id: uid(), ticketId: t.id, from: prevStatus, to: t.status, at, recordedAt: nowIso });
      } else if (terminal && prevClosedAt !== t.closedAt) {
        const last = events.filter((e) => e.to === t.status && e.from !== null).sort((a, b) => toMs(a.recordedAt) - toMs(b.recordedAt)).pop();
        if (last) { last.at = t.closedAt; last.editedAt = nowIso; }
      }
    }
    t.updatedAt = strictlyAfter(existing && existing.updatedAt, nowIso);
    if (!existing) data.tickets.push(t);
    return { ticket: t, removed };
  }

  /* ---------- الحالة عبر الزمن والتقرير ---------- */
  function eventsByTicket(data) {
    const map = new Map();
    for (const e of data.history) { if (!map.has(e.ticketId)) map.set(e.ticketId, []); map.get(e.ticketId).push(e); }
    for (const list of map.values()) list.sort((a, b) => toMs(a.at) - toMs(b.at) || toMs(a.recordedAt) - toMs(b.recordedAt));
    return map;
  }
  /** حالة البلاغ قبل اللحظة ms مباشرة (null إن لم يكن قد ورد بعد). */
  function statusBefore(ticket, events, ms) {
    if (toMs(ticket.reportedAt) >= ms) return null;
    let s = 'جديد';
    for (const e of events || []) { if (toMs(e.at) < ms) s = e.to; else break; }
    return s;
  }
  function inScope(data, t, scope) {
    if (scope.branchId && t.branchId !== scope.branchId) return false;
    if (scope.regionId && t.regionId !== scope.regionId) return false;
    return true;
  }
  function topCounts(list, keyFn, limit = 5) {
    const m = new Map();
    for (const x of list) { const k = keyFn(x) || 'غير محدد'; m.set(k, (m.get(k) || 0) + 1); }
    return [...m.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ar')).slice(0, limit);
  }

  function buildReport(data, opts, now = new Date()) {
    const startMs = dayStartMs(opts.start), endEx = dayStartMs(opts.end) + DAY_MS;
    if (isNaN(startMs) || isNaN(endEx) || startMs >= endEx) throw new AppError('حدد فترة تقرير صحيحة.');
    const nowMs = toMs(now);
    const evMap = eventsByTicket(data);
    const tickets = data.tickets.filter((t) => inScope(data, t, opts));
    const rel = new Map();
    const mark = (t, flag) => { if (!rel.has(t.id)) rel.set(t.id, { ticket: t, flags: {} }); rel.get(t.id).flags[flag] = true; };
    const opening = [], fresh = [], done = [], cancelled = [], reopened = [], remaining = [];
    for (const t of tickets) {
      const ev = evMap.get(t.id) || [];
      const s0 = statusBefore(t, ev, startMs);
      if (isOpenStatus(s0)) { opening.push(t); mark(t, 'opening'); }
      const r = toMs(t.reportedAt);
      if (r >= startMs && r < endEx) { fresh.push(t); mark(t, 'new'); }
      let state = s0;
      for (const e of ev) {
        const at = toMs(e.at);
        if (at < startMs) continue;
        if (at >= endEx) break;
        if (e.from === null) { state = e.to; continue; }
        if (isOpenStatus(state) && TERMINAL.includes(e.to)) { (e.to === 'تم الإنجاز' ? done : cancelled).push({ ticket: t, at: e.at }); mark(t, e.to === 'تم الإنجاز' ? 'done' : 'cancelled'); }
        else if (TERMINAL.includes(state) && isOpenStatus(e.to)) { reopened.push({ ticket: t, at: e.at }); mark(t, 'reopened'); }
        state = e.to;
      }
      const s1 = statusBefore(t, ev, endEx);
      if (isOpenStatus(s1)) { remaining.push(t); mark(t, 'remaining'); }
    }
    const doneTickets = [...new Map(done.map((d) => [d.ticket.id, d.ticket])).values()];
    const withCost = doneTickets.filter((t) => t.cost != null);
    const openNow = tickets.filter((t) => isOpenStatus(t.status));
    const overdueNow = openNow.filter((t) => t.dueAt && toMs(t.dueAt) < nowMs).sort((a, b) => toMs(a.dueAt) - toMs(b.dueAt));
    const decisions = openNow.filter((t) => t.status === WAITING_STATUS && DECISION_WAITING.includes(t.waitingId))
      .sort((a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority) || toMs(a.reportedAt) - toMs(b.reportedAt));
    return {
      start: opts.start, end: opts.end, startMs, endEx,
      scope: { regionId: opts.regionId || '', branchId: opts.branchId || '' },
      opening, fresh, done, cancelled, reopened, remaining, doneTickets,
      costTotal: withCost.reduce((s, t) => s + t.cost, 0), costCount: withCost.length,
      costMissing: doneTickets.filter((t) => t.cost == null),
      overdueNow, decisions,
      topBranches: topCounts(fresh, (t) => itemName(data, 'branches', t.branchId)),
      topEquipment: topCounts(fresh, (t) => itemName(data, 'equipment', t.equipmentId)),
      related: [...rel.values()],
      balanced: opening.length + fresh.length - done.length - cancelled.length + reopened.length === remaining.length,
    };
  }

  /* ---------- التحقق من الصور ---------- */
  function sniffImage(bytes) {
    const b = bytes;
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'image/jpeg', ext: 'jpg' };
    if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return { type: 'image/png', ext: 'png' };
    if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return { type: 'image/gif', ext: 'gif' };
    if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return { type: 'image/webp', ext: 'webp' };
    return null;
  }
  /** يقرأ بداية الملف ويتحقق من نوعه الفعلي وحجمه. */
  async function checkImage(file) {
    if (!file || !file.size) throw new AppError(`الملف «${file && file.name}» فارغ.`, 'file');
    if (file.size > MAX_IMAGE_BYTES) throw new AppError(`الصورة «${file.name}» أكبر من ${MAX_IMAGE_BYTES / 1048576} ميغابايت.`, 'file');
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const kind = sniffImage(head);
    if (!kind) throw new AppError(`الملف «${file.name}» ليس صورة مدعومة. استخدم JPG أو PNG أو WEBP أو GIF.`, 'file');
    return kind;
  }

  /* ---------- الحفظ في مجلد عبر واجهة FileSystem (FS Access أو بديل في الذاكرة/Node) ---------- */
  async function getFile(dir, path, create) {
    const parts = path.split('/');
    let d = dir;
    for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create });
    return { dir: d, handle: await d.getFileHandle(parts[parts.length - 1], { create }), name: parts[parts.length - 1] };
  }
  async function readText(dir, path) { const { handle } = await getFile(dir, path, false); return (await handle.getFile()).text(); }
  async function writeBlob(dir, path, data) {
    const { handle } = await getFile(dir, path, true);
    const w = await handle.createWritable(); // يكتب إلى ملف مؤقت ولا يستبدل الأصل إلا عند close()
    try { await w.write(data); await w.close(); } catch (e) { try { await w.abort(); } catch (_) { /* تجاهل */ } throw e; }
  }
  async function removePath(dir, path) { const parts = path.split('/'); let d = dir; for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p); await d.removeEntry(parts[parts.length - 1]); }
  async function exists(dir, path) { try { await getFile(dir, path, false); return true; } catch (e) { return false; } }
  async function dirHasEntries(dir, name) {
    try { const d = await dir.getDirectoryHandle(name); for await (const _ of d.keys()) return true; } catch (e) { /* لا يوجد */ }
    return false;
  }
  const isNotFound = (e) => e && (e.name === 'NotFoundError' || e.code === 'ENOENT');

  class FolderStore {
    constructor(dir, opts = {}) {
      this.dir = dir;
      this.now = opts.now || (() => new Date());
      this.lock = opts.lock || ((fn) => fn());
      this.data = null;
      this.blocked = null;
      this.missingFiles = [];
      this.hooks = opts.hooks || {};
    }
    /** فتح المجلد: إنشاء ملف فارغ في أول تشغيل فقط، والتحقق من الملف الموجود قبل السماح بالكتابة. */
    async open() {
      this.blocked = null;
      let text;
      try { text = await readText(this.dir, MAIN_FILE); } catch (e) {
        if (!isNotFound(e)) throw this._block(new AppError('تعذر قراءة maintenance.json: ' + (e.message || e.name), 'read'));
        const traces = (await exists(this.dir, BACKUP_FILE)) || (await dirHasEntries(this.dir, UPLOADS_DIR)) || (await dirHasEntries(this.dir, BACKUP_DIR));
        if (traces) throw this._block(new AppError('ملف maintenance.json مفقود لكن المجلد يحتوي صورًا أو نسخًا احتياطية. لن يُنشأ ملف فارغ فوقها. استعد آخر نسخة سليمة أو اختر المجلد الصحيح.', 'missing'));
        const fresh = emptyData(this.now());
        await this.dir.getDirectoryHandle(UPLOADS_DIR, { create: true });
        await writeBlob(this.dir, MAIN_FILE, JSON.stringify(fresh, null, 1));
        this.data = parseData(await readText(this.dir, MAIN_FILE));
        this.created = true;
        return this.data;
      }
      try { this.data = parseData(text); } catch (e) { throw this._block(e); }
      try { await this.dir.getDirectoryHandle(UPLOADS_DIR); } catch (e) { if (isNotFound(e)) await this.dir.getDirectoryHandle(UPLOADS_DIR, { create: true }); else throw e; }
      this.missingFiles = [];
      for (const t of this.data.tickets) for (const a of t.attachments) if (!(await exists(this.dir, a.path))) this.missingFiles.push({ ticketId: t.id, path: a.path });
      return this.data;
    }
    _block(err) { this.blocked = err; this.data = null; return err; }

    /** هل تغيّر الملف على القرص منذ آخر قراءة؟ */
    async diskRevision() { const d = parseData(await readText(this.dir, MAIN_FILE)); return d.revision; }
    async reload() { return this.open(); }

    /**
     * معاملة حفظ: تُنفَّذ بالتسلسل (قفل)، تُطبَّق على أحدث نسخة من القرص، تكتب الصور أولًا ثم الملف الرئيسي،
     * وتتحقق من قابلية قراءته. عند أي فشل تُحذف صور هذه المحاولة ويبقى آخر ملف سليم.
     */
    async transact(mutator, files = []) {
      if (this.blocked) throw new AppError('الحفظ موقوف: ' + this.blocked.message, 'blocked');
      if (!this.data) throw new AppError('لم يُفتح مجلد الحفظ بعد.', 'blocked');
      return this.lock(async () => {
        let prevText;
        try { prevText = await readText(this.dir, MAIN_FILE); } catch (e) { throw new AppError('تعذر قراءة ملف البيانات قبل الحفظ. تحقق من مجلد الحفظ وإذن الوصول.', 'read'); }
        let fresh;
        try { fresh = parseData(prevText); } catch (e) { this._block(e); throw e; }
        const draft = clone(fresh);
        const result = await mutator(draft);
        draft.revision = fresh.revision + 1;
        draft.savedAt = strictlyAfter(fresh.savedAt, new Date(toMs(this.now())).toISOString());
        const text = JSON.stringify(draft, null, 1);
        validateData(JSON.parse(text));
        const written = [];
        let mainTouched = false;
        try {
          for (const f of files) {
            if (this.hooks.beforeFile) await this.hooks.beforeFile(f);
            await writeBlob(this.dir, f.path, f.blob);
            written.push(f.path);
          }
          await writeBlob(this.dir, BACKUP_FILE, prevText);
          const snap = `${BACKUP_DIR}/maintenance-${riyadhDate(this.now())}.json`;
          if (!(await exists(this.dir, snap))) await writeBlob(this.dir, snap, prevText);
          if (this.hooks.beforeMain) await this.hooks.beforeMain();
          mainTouched = true;
          await writeBlob(this.dir, MAIN_FILE, text);
          const check = parseData(await readText(this.dir, MAIN_FILE));
          if (check.revision !== draft.revision) throw new AppError('لم يتطابق الملف بعد الكتابة.', 'verify');
        } catch (e) {
          for (const p of written) { try { await removePath(this.dir, p); } catch (_) { /* تجاهل */ } }
          if (mainTouched) {
            try { const cur = await readText(this.dir, MAIN_FILE); parseData(cur); if (JSON.parse(cur).revision !== fresh.revision) await writeBlob(this.dir, MAIN_FILE, prevText); } catch (_) { try { await writeBlob(this.dir, MAIN_FILE, prevText); } catch (__) { /* تجاهل */ } }
          }
          throw new AppError('فشل الحفظ ولم يُعتمد شيء. آخر بيانات سليمة لم تتغير. السبب: ' + (e.message || e.name), 'write', { cause: e });
        }
        this.data = draft;
        if (result && result.removed) for (const a of result.removed) { try { await removePath(this.dir, a.path); } catch (_) { /* يبقى ملفًا يتيمًا لا يضر */ } }
        return result;
      });
    }
    async readAttachment(path) { const { handle } = await getFile(this.dir, path, false); return handle.getFile(); }

    /** استعادة آخر نسخة سليمة (maintenance.backup.json أو أحدث لقطة يومية سليمة). */
    async restoreLatestBackup() {
      const candidates = [BACKUP_FILE];
      try { const d = await this.dir.getDirectoryHandle(BACKUP_DIR); const names = []; for await (const n of d.keys()) if (/^maintenance-\d{4}-\d{2}-\d{2}\.json$/.test(n)) names.push(n); names.sort().reverse(); candidates.push(...names.map((n) => BACKUP_DIR + '/' + n)); } catch (e) { /* لا توجد لقطات */ }
      for (const c of candidates) {
        let text; try { text = await readText(this.dir, c); parseData(text); } catch (e) { continue; }
        try { const bad = await readText(this.dir, MAIN_FILE); await writeBlob(this.dir, `${BACKUP_DIR}/damaged-${Date.now()}.json`, bad); } catch (e) { /* لا يوجد ملف تالف لحفظه */ }
        await writeBlob(this.dir, MAIN_FILE, text);
        await this.open();
        return c;
      }
      throw new AppError('لم أجد نسخة احتياطية سليمة داخل المجلد. استعد مجلد data من نسختك الخارجية.', 'nobackup');
    }
  }

  /* ---------- نظام ملفات في الذاكرة (للعرض التوضيحي والاختبارات) ---------- */
  class MemFile {
    constructor(name) { this.kind = 'file'; this.name = name; this.blob = new Blob([]); this.modified = Date.now(); }
    async getFile() { const f = this.blob; f.lastModified = this.modified; return f; }
    async createWritable() { const self = this; let parts = []; return { async write(d) { parts.push(d); }, async close() { self.blob = new Blob(parts); self.modified = Date.now(); }, async abort() { parts = []; } }; }
  }
  class MemDir {
    constructor(name = 'memory') { this.kind = 'directory'; this.name = name; this.entries = new Map(); }
    async getDirectoryHandle(n, o = {}) { let e = this.entries.get(n); if (!e) { if (!o.create) throw Object.assign(new Error('not found'), { name: 'NotFoundError' }); e = new MemDir(n); this.entries.set(n, e); } if (e.kind !== 'directory') throw Object.assign(new Error('type'), { name: 'TypeMismatchError' }); return e; }
    async getFileHandle(n, o = {}) { let e = this.entries.get(n); if (!e) { if (!o.create) throw Object.assign(new Error('not found'), { name: 'NotFoundError' }); e = new MemFile(n); this.entries.set(n, e); } if (e.kind !== 'file') throw Object.assign(new Error('type'), { name: 'TypeMismatchError' }); return e; }
    async removeEntry(n) { if (!this.entries.delete(n)) throw Object.assign(new Error('not found'), { name: 'NotFoundError' }); }
    async *keys() { yield* this.entries.keys(); }
  }

  const api = {
    TZ, FORMAT, SCHEMA_VERSION, MAIN_FILE, BACKUP_FILE, BACKUP_DIR, UPLOADS_DIR, STATUSES, TERMINAL, PRIORITIES, WAITING_STATUS,
    DECISION_WAITING, LIST_KINDS, TICKET_LIST_FIELDS, MAX_IMAGE_BYTES, MAX_IMAGES_PER_TICKET, DAY_MS, AppError,
    riyadhParts, riyadhDate, riyadhInput, fromRiyadhInput, dayStartMs, addDays, excelDate, toMs,
    formatDateTime, formatDate, formatLongDate, formatClock, formatMoney,
    uid, clone, normName, isOpenStatus, emptyData, defaultLists, validateData, parseData,
    listItem, itemName, findDuplicate, upsertListItem, parseCost, validateTicketInput, applyTicketSave,
    eventsByTicket, statusBefore, buildReport, sniffImage, checkImage, FolderStore, MemDir, readText, writeBlob, exists,
  };
  root.MO = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
