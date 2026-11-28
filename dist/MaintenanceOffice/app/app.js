/* مكتب الصيانة — الواجهة. يعتمد على MO من core.js */
(function () {
  'use strict';
  const MO = window.MO;
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const now = () => new Date();
  const todayStr = () => MO.riyadhDate(now());

  const S = {
    mode: 'none', // none | folder | demo
    status: 'none', // none | prompt | ok | blocked | unsupported | demo | denied
    store: null, handle: null, dirName: '', error: null, lastSavedAt: null,
    screen: 'today', prevScreen: 'today', todayFilter: 'all', listKind: 'branches', editingItem: null,
  };
  const data = () => (S.store && S.store.data) || null;
  const fsSupported = typeof window.showDirectoryPicker === 'function';

  /* ---------- أدوات صغيرة ---------- */
  let toastTimer;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2600); }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); } catch (e) {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } finally { ta.remove(); }
    }
    toast('تم النسخ: ' + text.slice(0, 40));
  }
  const name = (kind, id) => (data() ? MO.itemName(data(), kind, id) : '');
  const ticketById = (id) => (data() ? data().tickets.find((t) => t.id === id) : null);
  function prioTag(p) { return `<span class="tag ${p === 'حرجة' ? 'crit' : p === 'عالية' ? 'high' : 'none'}">${esc(p)}</span>`; }
  function statusTag(t) {
    if (t.status === 'تم الإنجاز') return '<span class="tag done">تم الإنجاز</span>';
    if (t.status === 'ملغي') return '<span class="tag cancel">ملغي</span>';
    if (t.status === MO.WAITING_STATUS) return `<span class="tag wait">بانتظار: ${esc(name('waiting', t.waitingId) || 'إجراء')}</span>`;
    return `<span class="tag none">${esc(t.status)}</span>`;
  }
  function dueTag(t) {
    if (!MO.isOpenStatus(t.status)) return t.dueAt ? esc(MO.formatDateTime(t.dueAt)) : '—';
    if (!t.dueAt) return '<span class="tag none">بلا موعد</span>';
    const ms = Date.parse(t.dueAt);
    const label = esc(MO.formatDateTime(t.dueAt));
    if (ms < now().getTime()) return `<span class="tag late">متأخر</span> ${label}`;
    if (MO.riyadhDate(t.dueAt) === todayStr()) return `<span class="tag today">اليوم</span> ${label}`;
    return label;
  }
  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  function loadScript(src, check) {
    if (check()) return Promise.resolve();
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = () => res(); s.onerror = () => rej(new Error('تعذر تحميل ' + src + '. تأكد أن مجلد app كامل بجانب Index.html.')); document.head.appendChild(s); });
  }

  /* ---------- الساعة ---------- */
  function tick() {
    const d = now();
    $('clockDate').textContent = MO.formatLongDate(d);
    $('clockTime').textContent = MO.formatClock(d);
  }
  tick(); setInterval(tick, 1000);
  let lastMinute = '';
  setInterval(() => { const m = MO.riyadhInput(now()); if (m !== lastMinute) { lastMinute = m; if (S.screen === 'today' && data()) renderToday(); } }, 5000);

  /* ---------- حفظ مقبض المجلد (المقبض فقط، لا بيانات) ---------- */
  const idb = {
    open() { return new Promise((res, rej) => { const r = indexedDB.open('maintenance-office', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
    async get(k) { try { const db = await this.open(); return await new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); } catch (e) { return null; } },
    async set(k, v) { try { const db = await this.open(); await new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); } catch (e) { /* ليس ضروريًا للحفظ */ } },
  };
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('maintenance-office') : null;
  const lock = (fn) => (navigator.locks && navigator.locks.request ? navigator.locks.request('maintenance-office-write', () => fn()) : fn());

  /* ---------- ربط المجلد ---------- */
  async function init() {
    if (!fsSupported) { setStatus('unsupported'); render(); return; }
    const h = await idb.get('dir');
    if (h) {
      S.handle = h; S.dirName = h.name;
      let p = 'prompt';
      try { p = await h.queryPermission({ mode: 'readwrite' }); } catch (e) { /* مقبض غير صالح */ }
      if (p === 'granted') { await connect(h); return; }
      setStatus('prompt');
    } else setStatus('none');
    render();
  }
  async function pickFolder() {
    if (!fsSupported) { setStatus('unsupported'); render(); return; }
    if (!confirmLeaveForm()) return;
    let h;
    try { h = await window.showDirectoryPicker({ id: 'maintenance-data', mode: 'readwrite', startIn: 'documents' }); } catch (e) {
      if (e.name === 'AbortError') { toast('لم يُختر مجلد.'); return; }
      S.error = e.name === 'SecurityError' || e.name === 'NotAllowedError'
        ? 'ميزة اختيار المجلد محجوبة في هذا المتصفح أو بسياسة الجهاز. لن تُحفظ أي بيانات. جرّب Chrome أو Edge، أو اطلب من مسؤول الأجهزة السماح بالوصول إلى الملفات.'
        : 'تعذر فتح نافذة اختيار المجلد: ' + (e.message || e.name);
      setStatus(S.mode === 'folder' ? S.status : 'denied'); render(); return;
    }
    const names = []; try { for await (const n of h.keys()) { names.push(n); if (names.length > 200) break; } } catch (e) { /* سيظهر الخطأ عند الفتح */ }
    if (names.includes('Index.html') && names.includes('app')) { S.error = 'اخترت مجلد التطبيق نفسه. افتحه واختر مجلد data الموجود بداخله.'; render(); return; }
    const hasData = names.includes(MO.MAIN_FILE) || names.includes(MO.BACKUP_FILE);
    const others = names.filter((n) => !['uploads', 'backups', 'اقرأني.txt', '.DS_Store', 'desktop.ini', 'Thumbs.db'].includes(n) && !/^maintenance/.test(n));
    if (!hasData && others.length && !confirm(`المجلد «${h.name}» لا يحتوي بيانات مكتب الصيانة وفيه ملفات أخرى (${others.slice(0, 3).join('، ')}…).\nالأفضل اختيار مجلد data المرفق مع التطبيق. هل تريد استخدام هذا المجلد رغم ذلك؟`)) return;
    try { const p = await h.requestPermission({ mode: 'readwrite' }); if (p !== 'granted') { S.error = 'لم يُمنح إذن الكتابة على المجلد. لن تُحفظ البيانات حتى تسمح بالقراءة والكتابة.'; setStatus('denied'); render(); return; } } catch (e) { /* بعض الإصدارات تمنح الإذن مع الاختيار */ }
    S.handle = h; S.dirName = h.name;
    await connect(h, true);
  }
  async function reconnect() {
    if (!S.handle) return pickFolder();
    let p;
    try { p = await S.handle.requestPermission({ mode: 'readwrite' }); } catch (e) { p = 'denied'; }
    if (p !== 'granted') { S.error = 'رُفض إذن الوصول إلى مجلد الحفظ. لن تُحفظ البيانات حتى يُعاد ربط المجلد.'; setStatus('prompt'); render(); return; }
    await connect(S.handle);
  }
  async function connect(h, fresh) {
    S.mode = 'folder'; S.error = null; S.handle = h; S.dirName = h.name;
    const store = new MO.FolderStore(h, { lock });
    S.store = store;
    try {
      await store.open();
      await idb.set('dir', h);
      let perm = 'granted';
      try { if (h.queryPermission) perm = await h.queryPermission({ mode: 'readwrite' }); } catch (e) { perm = 'prompt'; }
      if (perm !== 'granted') { setStatus('prompt'); S.error = 'البيانات معروضة للقراءة فقط. لا يوجد إذن كتابة على المجلد.'; render(); return; }
      setStatus('ok');
      if (store.created) toast('أُنشئ ملف بيانات جديد في المجلد ' + h.name);
      else if (fresh) toast(`فُتحت البيانات: ${store.data.tickets.length} بلاغ`);
    } catch (e) {
      if (e && e.name === 'NotAllowedError') { setStatus('prompt'); S.error = 'يحتاج المتصفح إذنًا جديدًا للوصول إلى مجلد الحفظ.'; }
      else { setStatus('blocked'); S.error = e.message || String(e); }
      if (fresh) await idb.set('dir', h);
    }
    render();
  }
  function setStatus(s) { S.status = s; }
  function startDemo() {
    if (!confirmLeaveForm()) return;
    loadScript('app/demo-data.js', () => !!window.MO_DEMO).then(async () => {
      S.mode = 'demo'; S.error = null; S.dirName = '';
      S.store = new MO.FolderStore(new MO.MemDir('عرض'), { lock: (fn) => fn() });
      await S.store.open();
      await S.store.transact((d) => window.MO_DEMO.fill(d, MO, now()));
      setStatus('demo'); go('today'); render();
    }).catch((e) => { S.error = e.message; render(); });
  }
  async function restoreBackup() {
    if (!S.store) return;
    if (!confirm('سيُستبدل ملف maintenance.json الحالي بآخر نسخة سليمة داخل المجلد (maintenance.backup.json أو أحدث لقطة يومية). يُحفظ الملف الحالي باسم damaged-… في مجلد backups. هل تريد المتابعة؟')) return;
    try { const used = await S.store.restoreLatestBackup(); S.error = null; setStatus('ok'); toast('تمت الاستعادة من ' + used); } catch (e) { S.error = e.message; setStatus('blocked'); }
    render();
  }
  /** مزامنة عند الرجوع للتبويب أو عند حفظ من تبويب آخر. */
  async function syncFromDisk() {
    if (S.mode !== 'folder' || S.status !== 'ok' || !S.store || !S.store.data) return;
    try {
      const d = MO.parseData(await MO.readText(S.store.dir, MO.MAIN_FILE));
      if (d.revision !== S.store.data.revision) { S.store.data = d; renderCurrent(true); toast('حُدّثت البيانات من نافذة أخرى.'); }
    } catch (e) {
      if (e.name === 'NotAllowedError' || e.name === 'SecurityError') { setStatus('prompt'); S.error = 'انتهى إذن الوصول إلى مجلد الحفظ. اضغط «إعادة ربط مجلد الحفظ».'; }
      else if (e.name === 'NotFoundError') { setStatus('blocked'); S.error = 'لم يعد مجلد الحفظ أو ملف البيانات موجودًا في مكانه. أعد ربط المجلد.'; }
      else { setStatus('blocked'); S.error = e.message; }
      renderChrome();
    }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncFromDisk(); });
  window.addEventListener('focus', syncFromDisk);
  if (channel) channel.onmessage = (m) => { if (m.data && m.data.type === 'saved') syncFromDisk(); };

  /** كل الكتابات تمر من هنا. */
  async function commit(mutator, files) {
    if (S.mode === 'none' || !S.store) throw new MO.AppError('لا يمكن الحفظ: لم يُربط مجلد الحفظ بعد. اضغط «اختيار مجلد الحفظ» ثم أعد المحاولة؛ مدخلاتك باقية.', 'nostore');
    if (S.status === 'prompt') throw new MO.AppError('لا يمكن الحفظ: يحتاج مجلد الحفظ إذنًا جديدًا. اضغط «إعادة ربط مجلد الحفظ» ثم أعد المحاولة؛ مدخلاتك باقية.', 'perm');
    if (S.status === 'blocked') throw new MO.AppError('الحفظ موقوف: ' + (S.error || ''), 'blocked');
    try {
      const r = await S.store.transact(mutator, files);
      S.lastSavedAt = now();
      if (channel && S.mode === 'folder') channel.postMessage({ type: 'saved', revision: S.store.data.revision });
      renderChrome();
      return r;
    } catch (e) {
      const cause = e.cause || e;
      if (cause && (cause.name === 'NotAllowedError' || cause.name === 'SecurityError')) { setStatus('prompt'); S.error = 'انتهى إذن الوصول إلى مجلد الحفظ.'; renderChrome(); }
      else if (e.code === 'corrupt') { setStatus('blocked'); S.error = e.message; renderChrome(); }
      throw e;
    }
  }

  /* ---------- الرأس والتنبيهات ---------- */
  function renderChrome() {
    const st = $('storage');
    const folder = esc(S.dirName || '');
    const saved = S.lastSavedAt ? ` · آخر حفظ ${esc(MO.formatClock(S.lastSavedAt))}` : '';
    const html = {
      none: '<span class="chip warn">لم يُختر مجلد الحفظ</span><button type="button" class="btn small" data-act="pick">اختيار مجلد الحفظ</button>',
      prompt: `<span class="chip warn">مجلد الحفظ «${folder}» يحتاج إذنًا</span><button type="button" class="btn small primary" data-act="reconnect">إعادة ربط مجلد الحفظ</button>`,
      denied: '<span class="chip bad">لا يوجد مجلد حفظ</span><button type="button" class="btn small" data-act="pick">اختيار مجلد الحفظ</button>',
      ok: `<span class="chip ok" title="المجلد المختار">مجلد الحفظ: ${folder} · متصل${saved}</span><button type="button" class="btn small" data-act="pick">تغيير</button>`,
      blocked: `<span class="chip bad">الحفظ موقوف: ${folder}</span><button type="button" class="btn small" data-act="pick">اختيار مجلد</button>`,
      unsupported: '<span class="chip bad">المتصفح لا يدعم الحفظ في مجلد</span>',
      demo: '<span class="chip demo">عرض توضيحي — لا يُحفظ شيء</span><button type="button" class="btn small" data-act="pick">اختيار مجلد الحفظ</button>',
    }[S.status];
    st.innerHTML = html;
    const b = $('banner');
    let cls = '', body = '';
    if (S.status === 'unsupported') { cls = 'bad'; body = '<p><b>هذا المتصفح لا يسمح بالحفظ في مجلد على الجهاز.</b> افتح Index.html في Google Chrome أو Microsoft Edge على الكمبيوتر (الإصدار 86 أو أحدث). لن يُحفظ أي بلاغ في هذا المتصفح، ولا يحفظ التطبيق البيانات في ذاكرة المتصفح بديلًا عن المجلد.</p><div class="actions"><button type="button" class="btn" data-act="demo">تجربة ببيانات توضيحية (لا تُحفظ)</button></div>'; }
    else if (S.status === 'blocked') { cls = 'bad'; body = `<p><b>الحفظ موقوف لحماية بياناتك.</b> ${esc(S.error)}</p><p>لن يكتب التطبيق على المجلد حتى تُستعاد البيانات.</p><div class="actions"><button type="button" class="btn primary" data-act="restore">استعادة آخر نسخة سليمة من داخل المجلد</button><button type="button" class="btn" data-act="pick">اختيار مجلد آخر</button></div>`; }
    else if (S.status === 'prompt') { cls = 'warn'; body = `<p><b>يحتاج المتصفح إذنك لفتح مجلد الحفظ «${folder}».</b> ${S.error ? esc(S.error) + ' ' : ''}لن تُحفظ تعديلات حتى تضغط «إعادة ربط مجلد الحفظ».</p><div class="actions"><button type="button" class="btn primary" data-act="reconnect">إعادة ربط مجلد الحفظ</button><button type="button" class="btn" data-act="pick">اختيار مجلد آخر</button></div>`; }
    else if (S.status === 'demo') { cls = 'demo'; body = '<p><b>وضع العرض التوضيحي:</b> الأسماء والبلاغات هنا وهمية وتبقى في هذه الصفحة فقط، وتختفي عند إغلاقها. للعمل الفعلي اضغط «اختيار مجلد الحفظ».</p>'; }
    else if (S.error) { cls = 'bad'; body = `<p>${esc(S.error)}</p>`; }
    else if (S.status === 'ok' && S.store && S.store.missingFiles.length) { cls = 'warn'; body = `<p>${S.store.missingFiles.length} صورة مسجلة في البلاغات غير موجودة داخل uploads. تأكد أنك نقلت مجلد data كاملًا. أول البلاغات: ${esc([...new Set(S.store.missingFiles.map((m) => m.ticketId))].slice(0, 5).join('، '))}</p>`; }
    b.className = 'banner ' + cls; b.innerHTML = body; b.hidden = !body;
    document.documentElement.style.setProperty('--top-h', document.querySelector('.top').offsetHeight + 'px');
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const act = a.dataset.act;
    if (act === 'pick') pickFolder();
    else if (act === 'reconnect') reconnect();
    else if (act === 'demo') startDemo();
    else if (act === 'restore') restoreBackup();
  });

  /* ---------- التنقل ---------- */
  const SCREENS = ['today', 'form', 'log', 'lists', 'report'];
  function go(screen, opts = {}) {
    if (!SCREENS.includes(screen)) screen = 'today';
    if (S.screen === 'form' && screen !== 'form' && !opts.force && !confirmLeaveForm()) { history.replaceState(null, '', '#form'); return false; }
    if (screen !== 'form') S.prevScreen = screen;
    S.screen = screen;
    if (location.hash !== '#' + screen) history.replaceState(null, '', '#' + screen);
    if (screen === 'form' && !F.active) openForm(null, true);
    render();
    window.scrollTo(0, 0);
    return true;
  }
  window.addEventListener('hashchange', () => go(location.hash.slice(1)));
  document.querySelector('.tabs').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-screen]'); if (!a) return;
    e.preventDefault();
    if (a.dataset.screen === 'form') { if (S.screen !== 'form') { if (!F.active) openForm(null, true); go('form'); } return; }
    go(a.dataset.screen);
  });
  $('newTicket').onclick = () => { if (S.screen === 'form' && F.dirty && !confirm('لديك بلاغ لم يُحفظ في النموذج. هل تريد تركه وبدء بلاغ جديد؟')) return; openForm(null, true); go('form', { force: true }); $('f-regionId').focus(); };

  function render() {
    renderChrome();
    const connected = !!data();
    $('welcome').hidden = connected || S.status === 'blocked' || S.status === 'unsupported' || S.status === 'prompt' || S.screen === 'form';
    $('welcomeNote').textContent = fsSupported ? '' : 'هذا المتصفح لا يدعم اختيار مجلد الحفظ. استخدم Chrome أو Edge.';
    for (const s of SCREENS) $('screen-' + s).hidden = !(S.screen === s && (connected || s === 'form'));
    document.querySelectorAll('.tabs a').forEach((a) => { if (a.dataset.screen === S.screen) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    renderCurrent();
  }
  function renderCurrent(fromSync) {
    if (!data()) return;
    if (S.screen === 'today') renderToday();
    else if (S.screen === 'log') renderLog();
    else if (S.screen === 'lists') renderLists();
    else if (S.screen === 'report') renderReport();
    else if (S.screen === 'form' && fromSync) refreshFormMeta();
  }

  /* ---------- ١. متابعة اليوم ---------- */
  const TODAY_FILTERS = [
    ['all', 'مفتوحة', () => true, ''],
    ['critical', 'حرجة', (t) => t.priority === 'حرجة', 'crit'],
    ['overdue', 'متأخرة', (t, n) => t.dueAt && Date.parse(t.dueAt) < n, 'late'],
    ['today', 'مواعيد اليوم', (t) => t.dueAt && MO.riyadhDate(t.dueAt) === todayStr(), ''],
    ['scheduled', 'زيارات مجدولة', (t) => t.status === 'مجدول', ''],
    ['approval', 'بانتظار موافقة أو عرض سعر', (t) => t.status === MO.WAITING_STATUS && MO.DECISION_WAITING.includes(t.waitingId), 'late'],
    ['parts', 'بانتظار قطع غيار', (t) => t.status === MO.WAITING_STATUS && t.waitingId === 'w-parts', 'late'],
    ['nodue', 'مفتوحة بلا موعد متابعة', (t) => !t.dueAt, ''],
  ];
  function renderToday() {
    const d = data(); const n = now().getTime();
    const open = d.tickets.filter((t) => MO.isOpenStatus(t.status));
    $('todayCards').innerHTML = TODAY_FILTERS.map(([k, label, fn, cls]) =>
      `<button type="button" class="card ${cls}" data-filter="${k}" aria-pressed="${S.todayFilter === k}">${esc(label)}<strong>${open.filter((t) => fn(t, n)).length}</strong></button>`).join('');
    const f = TODAY_FILTERS.find((x) => x[0] === S.todayFilter) || TODAY_FILTERS[0];
    const rank = (t) => (t.dueAt && Date.parse(t.dueAt) < n ? 0 : t.priority === 'حرجة' ? 1 : t.dueAt && MO.riyadhDate(t.dueAt) === todayStr() ? 2 : t.dueAt ? 3 : 4);
    const list = open.filter((t) => f[2](t, n)).sort((a, b) => rank(a) - rank(b) || MO.PRIORITIES.indexOf(a.priority) - MO.PRIORITIES.indexOf(b.priority) ||
      (a.dueAt ? Date.parse(a.dueAt) : Infinity) - (b.dueAt ? Date.parse(b.dueAt) : Infinity) || Date.parse(a.reportedAt) - Date.parse(b.reportedAt));
    $('todayTitle').textContent = f[0] === 'all' ? 'كل البلاغات المفتوحة — المتأخر والحرج أولًا' : f[1];
    $('todayNote').textContent = `${open.length} بلاغ مفتوح · «مواعيد اليوم» من موعد المتابعة المسجل، و«الزيارات المجدولة» من الحالة «مجدول».`;
    $('todayTable').innerHTML = ticketTable(list, [
      ['id', 'رقم البلاغ'], ['branch', 'الفرع'], ['equipment', 'المعدة'], ['priority', 'الأولوية'], ['status', 'الحالة'],
      ['owner', 'المسؤول'], ['next', 'الإجراء القادم'], ['due', 'الموعد'],
    ], 'لا توجد بلاغات مفتوحة في هذه القائمة.');
  }
  $('todayCards').addEventListener('click', (e) => { const b = e.target.closest('[data-filter]'); if (!b) return; S.todayFilter = S.todayFilter === b.dataset.filter ? 'all' : b.dataset.filter; renderToday(); });

  function cell(t, key) {
    switch (key) {
      case 'id': return `<span class="id">${esc(t.id)}</span>`;
      case 'reported': return esc(MO.formatDateTime(t.reportedAt));
      case 'region': return esc(name('regions', t.regionId));
      case 'branch': return esc(name('branches', t.branchId)) + (t.brandId ? `<span class="sub">${esc(name('brands', t.brandId))}</span>` : '');
      case 'equipment': return esc(name('equipment', t.equipmentId)) + (t.assetNo ? `<span class="sub">رقم ${esc(t.assetNo)}</span>` : '');
      case 'desc': return esc((t.description || '').slice(0, 140)) + ((t.description || '').length > 140 ? '…' : '');
      case 'priority': return prioTag(t.priority);
      case 'status': return statusTag(t);
      case 'owner': return esc(name('owners', t.ownerId)) || '—';
      case 'next': return esc(t.nextAction) || '—';
      case 'due': return dueTag(t);
      case 'cost': return t.cost == null ? '<span class="muted">غير مسجلة</span>' : `<span class="num">${esc(MO.formatMoney(t.cost))}</span>`;
      case 'files': return t.attachments.length ? `<button type="button" class="btn small" data-open="${esc(t.id)}">📎 ${t.attachments.length}</button>` : '—';
      case 'closed': return esc(MO.formatDateTime(t.closedAt)) || '—';
      default: return '';
    }
  }
  function ticketTable(list, cols, empty, limit = 500) {
    if (!list.length) return `<p class="empty">${esc(empty)}</p>`;
    const more = list.length > limit ? `<p class="muted">يُعرض أول ${limit} من ${list.length}. استخدم الفلاتر لتضييق النتائج.</p>` : '';
    return '<div class="tablewrap"><table class="resp"><thead><tr>' + cols.map((c) => `<th>${esc(c[1])}</th>`).join('') + '<th><span class="sr">إجراء</span></th></tr></thead><tbody>' +
      list.slice(0, limit).map((t) => `<tr class="row-click" data-open="${esc(t.id)}">` + cols.map((c) => `<td data-label="${esc(c[1])}"${c[0] === 'desc' ? ' class="desc"' : ''}>${cell(t, c[0])}</td>`).join('') +
        `<td data-label=""><button type="button" class="btn small" data-edit="${esc(t.id)}">تعديل</button></td></tr>`).join('') + '</tbody></table></div>' + more;
  }
  document.addEventListener('click', (e) => {
    const ed = e.target.closest('[data-edit]');
    if (ed) { e.stopPropagation(); editTicket(ed.dataset.edit); return; }
    const op = e.target.closest('[data-open]');
    if (op && !e.target.closest('dialog')) openDetails(op.dataset.open);
  });
  function editTicket(id) {
    const t = ticketById(id); if (!t) return;
    if (S.screen === 'form' && F.dirty && !(F.ticketId === id) && !confirm('لديك تغييرات غير محفوظة في النموذج. هل تريد تركها وفتح بلاغ آخر؟')) return;
    if ($('details').open) $('details').close();
    openForm(t, true); go('form', { force: true });
  }

  /* ---------- تفاصيل البلاغ ---------- */
  const detailUrls = [];
  async function openDetails(id) {
    const t = ticketById(id); if (!t) return;
    const d = data();
    detailUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    $('detailsTitle').innerHTML = `البلاغ <span class="id">${esc(t.id)}</span>`;
    const kv = [
      ['وقت ورود البلاغ', MO.formatDateTime(t.reportedAt)], ['المنطقة', name('regions', t.regionId)], ['الفرع', name('branches', t.branchId)],
      ['العلامة التجارية', name('brands', t.brandId)], ['مُرسل البلاغ', t.reporter], ['تصنيف المعدة', name('categories', t.categoryId)],
      ['المعدة', name('equipment', t.equipmentId)], ['رقم المعدة', t.assetNo], ['المسؤول', name('owners', t.ownerId)], ['جهة الصيانة', name('vendors', t.vendorId)],
      ['الإجراء القادم', t.nextAction], ['موعد المتابعة', MO.formatDateTime(t.dueAt)], ['الإجراء المنفّذ', t.actionTaken],
      ['التكلفة (ريال)', t.cost == null ? 'غير مسجلة' : MO.formatMoney(t.cost)], ['وقت الإغلاق', MO.formatDateTime(t.closedAt)],
      ['ملاحظات داخلية', t.notes], ['أُنشئ السجل', MO.formatDateTime(t.createdAt)], ['آخر تعديل', MO.formatDateTime(t.updatedAt)],
    ];
    const hist = d.history.filter((e) => e.ticketId === t.id).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || Date.parse(a.recordedAt) - Date.parse(b.recordedAt));
    $('detailsBody').innerHTML = `
      <p>${prioTag(t.priority)} ${statusTag(t)} ${MO.isOpenStatus(t.status) ? dueTag(t) : ''}</p>
      <p class="actions"><button type="button" class="btn primary" data-edit="${esc(t.id)}">تعديل البلاغ</button><button type="button" class="btn" data-copy="${esc(t.id)}">نسخ رقم البلاغ</button><button type="button" class="btn" data-copymsg="${esc(t.id)}">نسخ رسالة واتساب</button></p>
      <h3>وصف العطل</h3><p style="white-space:pre-wrap">${esc(t.description)}</p>
      <dl class="kv">${kv.filter((x) => x[1]).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      <h3>الصور (${t.attachments.length})</h3><div class="thumbs" id="detailThumbs">${t.attachments.length ? '' : '<p class="empty">لا توجد صور.</p>'}</div>
      <h3 style="margin-top:14px">سجل تغيّر الحالة</h3>
      <div class="tablewrap"><table><thead><tr><th>من</th><th>إلى</th><th>وقت التغيير</th><th>وقت التسجيل</th></tr></thead><tbody>${hist.map((e) => `<tr><td>${esc(e.from || 'تسجيل البلاغ')}</td><td>${esc(e.to)}</td><td>${esc(MO.formatDateTime(e.at))}</td><td class="muted">${esc(MO.formatDateTime(e.recordedAt))}</td></tr>`).join('')}</tbody></table></div>`;
    $('details').showModal();
    const box = $('detailThumbs');
    for (const a of t.attachments) {
      try {
        const file = await S.store.readAttachment(a.path);
        const url = URL.createObjectURL(file); detailUrls.push(url);
        box.insertAdjacentHTML('beforeend', `<a class="thumb" href="${url}" target="_blank" rel="noopener" title="فتح الصورة"><img src="${url}" alt="${esc(a.name)}"><div class="cap">${esc(a.name)}</div></a>`);
      } catch (e) { box.insertAdjacentHTML('beforeend', `<div class="thumb missing">الصورة غير موجودة<br>${esc(a.path)}</div>`); }
    }
  }
  $('details').addEventListener('click', (e) => {
    if (e.target === $('details') || e.target.closest('[data-close]')) { $('details').close(); return; }
    const c = e.target.closest('[data-copy]'); if (c) copyText(c.dataset.copy);
    const m = e.target.closest('[data-copymsg]'); if (m) copyText(whatsappText(ticketById(m.dataset.copymsg)));
  });
  function whatsappText(t) {
    return `تم تسجيل بلاغ الصيانة برقم ${t.id}\nالفرع: ${name('branches', t.branchId)}\nالمعدة: ${name('equipment', t.equipmentId)}\nالحالة: ${t.status}`;
  }

  /* ---------- القائمة القابلة للبحث ---------- */
  class Combo {
    constructor(root, cfg) {
      this.root = root; this.cfg = cfg; this.input = root.querySelector('input'); this.list = root.querySelector('ul');
      this.value = ''; this.items = []; this.hi = -1;
      this.list.id = this.input.id + '-list'; this.input.setAttribute('aria-controls', this.list.id);
      this.input.addEventListener('focus', () => { this.open(''); setTimeout(() => { if (document.activeElement === this.input) this.input.select(); }, 0); });
      this.input.addEventListener('click', () => this.open(this.matchesValue() ? '' : this.input.value));
      this.input.addEventListener('input', () => { this.value = ''; this.open(this.input.value); });
      this.input.addEventListener('keydown', (e) => this.key(e));
      this.input.addEventListener('blur', () => setTimeout(() => this.resolve(), 120));
      this.list.addEventListener('mousedown', (e) => { e.preventDefault(); const li = e.target.closest('li[data-i]'); if (li) this.choose(+li.dataset.i); });
    }
    options() { return this.cfg.options(); }
    matchesValue() { const o = this.options().find((x) => x.id === this.value); return o && o.name === this.input.value; }
    open(q) {
      const nq = MO.normName(q);
      const all = this.options();
      this.items = all.filter((o) => !nq || MO.normName(o.name).includes(nq) || MO.normName(o.hint || '').includes(nq)).slice(0, 80);
      if (this.cfg.add && q.trim() && !all.some((o) => MO.normName(o.name) === nq)) this.items.push({ add: true, name: q.trim().replace(/\s+/g, ' ') });
      this.hi = this.items.findIndex((o) => o.id === this.value);
      if (this.hi < 0 && q) this.hi = 0;
      this.draw();
    }
    draw() {
      this.list.innerHTML = this.items.length ? this.items.map((o, i) => o.add
        ? `<li role="option" class="add" data-i="${i}" aria-selected="${i === this.hi}">＋ إضافة «${esc(o.name)}» إلى ${esc(this.cfg.addLabel || 'القائمة')}</li>`
        : `<li role="option" data-i="${i}" id="${this.list.id}-${i}" aria-selected="${i === this.hi}"><span>${esc(o.name)}</span>${o.hint ? `<small>${esc(o.hint)}</small>` : ''}</li>`).join('')
        : `<li class="none">${esc(this.cfg.empty || 'لا توجد خيارات. أضفها من شاشة القوائم المرجعية.')}</li>`;
      this.list.hidden = false; this.input.setAttribute('aria-expanded', 'true');
      const cur = this.list.querySelector('[aria-selected=true]'); if (cur) { cur.scrollIntoView({ block: 'nearest' }); this.input.setAttribute('aria-activedescendant', cur.id || ''); }
    }
    close() { this.list.hidden = true; this.input.setAttribute('aria-expanded', 'false'); this.input.removeAttribute('aria-activedescendant'); }
    key(e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); if (this.list.hidden) { this.open(''); return; }
        const n = this.items.length; if (!n) return;
        this.hi = (this.hi + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; this.draw();
      } else if (e.key === 'Enter') {
        if (!this.list.hidden && this.hi >= 0) { e.preventDefault(); this.choose(this.hi); }
      } else if (e.key === 'Escape') { if (!this.list.hidden) { e.preventDefault(); e.stopPropagation(); this.close(); } }
      else if (e.key === 'Tab') { if (!this.list.hidden && this.hi >= 0 && this.input.value.trim() && !this.matchesValue() && !this.items[this.hi].add) this.choose(this.hi, true); }
    }
    choose(i, keepFocus) {
      const o = this.items[i]; if (!o) return;
      if (o.add) {
        const id = this.cfg.add(o.name);
        if (!id) { this.close(); return; }
        this.set(id); this.close(); this.cfg.onPick && this.cfg.onPick(id); markDirty(); return;
      }
      this.set(o.id); this.close(); this.cfg.onPick && this.cfg.onPick(o.id); markDirty();
      if (!keepFocus) this.input.focus();
    }
    set(id) {
      this.value = id || '';
      const o = this.options().find((x) => x.id === this.value) || (this.cfg.lookup && this.cfg.lookup(this.value));
      this.input.value = o ? o.name : '';
      setFieldError(this.cfg.field, '');
    }
    resolve() {
      if (document.activeElement === this.input) return;
      this.close();
      const text = this.input.value.trim();
      if (!text) { if (this.value) { this.value = ''; this.cfg.onPick && this.cfg.onPick(''); markDirty(); } return; }
      if (this.matchesValue()) return;
      const exact = this.options().find((o) => MO.normName(o.name) === MO.normName(text));
      if (exact) { this.set(exact.id); this.cfg.onPick && this.cfg.onPick(exact.id); markDirty(); return; }
      this.value = '';
      setFieldError(this.cfg.field, this.cfg.add ? 'اختر من القائمة أو اختر «＋ إضافة» لإضافته.' : 'اختر من القائمة.');
    }
  }

  /* ---------- ٢. نموذج البلاغ ---------- */
  const F = { active: false, ticketId: null, base: null, dirty: false, saving: false, pending: new Map(), newFiles: [], existing: [], remove: new Set(), urls: [], combos: {} };
  let tempSeq = 0;
  function listOptions(kind, field, filterFn, hintFn) {
    return () => {
      const d = data();
      const current = F.combos[field] ? F.combos[field].value : '';
      const base = d ? d.lists[kind].filter((x) => (x.active !== false || x.id === current) && (!filterFn || filterFn(x) || x.id === current)) : [];
      const opts = base.map((x) => ({ id: x.id, name: x.name, hint: [x.active === false ? 'معطّل' : '', hintFn ? hintFn(x) : ''].filter(Boolean).join(' · ') }));
      for (const p of F.pending.values()) if (p.kind === kind && (!filterFn || filterFn(p))) opts.push({ id: p.tempId, name: p.name, hint: 'جديد — يُضاف عند الحفظ' });
      return opts.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    };
  }
  function addPending(kind, nm, extra) {
    const d = data();
    if (!d) { toast('اربط مجلد الحفظ أولًا.'); return null; }
    const parentId = extra && extra.parentId || '';
    const dup = MO.findDuplicate(d, kind, nm, parentId);
    if (dup) { if (dup.active === false) { toast(`«${dup.name}» موجود لكنه معطّل. فعّله من القوائم المرجعية.`); return null; } return dup.id; }
    for (const p of F.pending.values()) if (p.kind === kind && MO.normName(p.name) === MO.normName(nm) && (p.parentId || '') === parentId) return p.tempId;
    const tempId = 'new:' + kind + ':' + (++tempSeq);
    F.pending.set(tempId, { tempId, kind, name: nm, parentId, ...(extra || {}) });
    return tempId;
  }
  const regionOf = (id) => { if (!id) return ''; if (id.startsWith('new:')) return (F.pending.get(id) || {}).parentId || ''; const b = MO.listItem(data(), 'branches', id); return b ? b.regionId || '' : ''; };
  const catOf = (id) => { if (!id) return ''; if (id.startsWith('new:')) return (F.pending.get(id) || {}).parentId || ''; const e = MO.listItem(data(), 'equipment', id); return e ? e.categoryId || '' : ''; };
  const lookupPending = (id) => (F.pending.get(id) ? { id, name: F.pending.get(id).name } : null);

  function setupCombos() {
    const C = (field, cfg) => { F.combos[field] = new Combo(document.querySelector(`.combo[data-field="${field}"]`), { field, lookup: lookupPending, ...cfg }); };
    const v = (f) => F.combos[f].value;
    C('regionId', { options: listOptions('regions', 'regionId'), add: (n) => addPending('regions', n), addLabel: 'المناطق',
      onPick: (id) => { if (v('branchId') && regionOf(v('branchId')) && regionOf(v('branchId')) !== id) F.combos.branchId.set(''); } });
    C('branchId', { options: listOptions('branches', 'branchId', (b) => !v('regionId') || (b.regionId || b.parentId) === v('regionId'), (b) => [v('regionId') ? '' : name('regions', b.regionId), name('brands', b.brandId)].filter(Boolean).join(' · ')),
      add: (n) => { if (!v('regionId')) { setFieldError('regionId', 'اختر المنطقة أولًا لإضافة فرع جديد.'); $('f-regionId').focus(); return null; } return addPending('branches', n, { parentId: v('regionId'), brandId: v('brandId') || '' }); }, addLabel: 'الفروع',
      empty: 'لا توجد فروع لهذه المنطقة. اكتب اسم الفرع لإضافته.',
      onPick: (id) => {
        if (!id) return;
        const r = regionOf(id); if (r && r !== v('regionId')) F.combos.regionId.set(r);
        const b = id.startsWith('new:') ? null : MO.listItem(data(), 'branches', id);
        if (b && b.brandId) F.combos.brandId.set(b.brandId);
      } });
    C('brandId', { options: listOptions('brands', 'brandId'), add: (n) => addPending('brands', n), addLabel: 'العلامات' });
    C('categoryId', { options: listOptions('categories', 'categoryId'), add: (n) => addPending('categories', n), addLabel: 'التصنيفات',
      onPick: (id) => { if (v('equipmentId') && catOf(v('equipmentId')) && catOf(v('equipmentId')) !== id) F.combos.equipmentId.set(''); } });
    C('equipmentId', { options: listOptions('equipment', 'equipmentId', (e) => !v('categoryId') || (e.categoryId || e.parentId) === v('categoryId'), (e) => (v('categoryId') ? '' : name('categories', e.categoryId))),
      add: (n) => addPending('equipment', n, { parentId: v('categoryId') || '' }), addLabel: 'المعدات', empty: 'لا توجد معدات لهذا التصنيف. اكتب اسم المعدة لإضافتها.',
      onPick: (id) => { const c = catOf(id); if (c && c !== v('categoryId')) F.combos.categoryId.set(c); } });
    C('ownerId', { options: listOptions('owners', 'ownerId'), add: (n) => addPending('owners', n), addLabel: 'المسؤولين' });
    C('vendorId', { options: listOptions('vendors', 'vendorId'), add: (n) => addPending('vendors', n), addLabel: 'جهات الصيانة' });
    C('waitingId', { options: listOptions('waiting', 'waitingId') });
    C('priority', { options: () => MO.PRIORITIES.map((p) => ({ id: p, name: p })) });
    C('status', { options: () => MO.STATUSES.map((p) => ({ id: p, name: p })), onPick: () => statusChanged(true) });
  }
  function statusChanged(user) {
    const s = F.combos.status.value;
    const waiting = s === MO.WAITING_STATUS;
    $('waitingField').hidden = !waiting;
    if (!waiting) setFieldError('waitingId', '');
    const term = MO.TERMINAL.includes(s);
    const ca = $('f-closedAt');
    ca.disabled = !term;
    if (term) { $('d-close').open = true; if (!ca.value) ca.value = F.base && F.base.status === s && F.base.closedAt ? MO.riyadhInput(F.base.closedAt) : MO.riyadhInput(now()); }
    else ca.value = '';
    if (user && waiting) setTimeout(() => $('f-waitingId').focus(), 0);
  }
  const TEXT = ['reporter', 'assetNo', 'description', 'nextAction', 'actionTaken', 'cost', 'notes'];
  function openForm(t, reset, keep) {
    F.urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    F.active = true; F.ticketId = t ? t.id : null; F.base = t ? MO.clone(t) : null; F.dirty = false; F.pending = new Map();
    F.newFiles = []; F.existing = t ? t.attachments.slice() : []; F.remove = new Set();
    clearErrors();
    const c = F.combos;
    for (const f of Object.keys(c)) c[f].set('');
    if (t) {
      for (const f of Object.keys(MO.TICKET_LIST_FIELDS)) c[f].set(t[f] || '');
      c.priority.set(t.priority); c.status.set(t.status);
      $('f-reportedAt').value = MO.riyadhInput(t.reportedAt);
      $('f-dueAt').value = MO.riyadhInput(t.dueAt);
      for (const k of TEXT) $('f-' + k).value = k === 'cost' ? (t.cost == null ? '' : String(t.cost)) : t[k] || '';
      $('f-closedAt').value = MO.riyadhInput(t.closedAt);
    } else {
      c.priority.set('عادية'); c.status.set('جديد');
      if (keep) { c.regionId.set(keep.regionId); c.branchId.set(keep.branchId); c.brandId.set(keep.brandId); }
      else { const regions = data() ? data().lists.regions.filter((r) => r.active !== false) : []; if (regions.length === 1) c.regionId.set(regions[0].id); }
      $('f-reportedAt').value = MO.riyadhInput(now());
      for (const id of ['f-dueAt', 'f-closedAt']) $(id).value = '';
      for (const k of TEXT) $('f-' + k).value = '';
    }
    $('f-files').value = '';
    statusChanged(false);
    $('d-follow').open = !!(t && (t.ownerId || t.vendorId || t.nextAction || t.dueAt)) || (t && t.status !== 'جديد') || false;
    $('d-close').open = !!(t && (MO.TERMINAL.includes(t.status) || t.actionTaken || t.cost != null));
    $('d-files').open = !!(t && (t.attachments.length || t.notes));
    $('formTitle').innerHTML = t ? `تعديل البلاغ <span class="id">${esc(t.id)}</span>` : 'تسجيل بلاغ جديد';
    refreshFormMeta();
    drawThumbs();
    setSaving(false);
  }
  function refreshFormMeta() {
    const t = F.ticketId ? ticketById(F.ticketId) : null;
    $('formMeta').textContent = t ? `أُنشئ ${MO.formatDateTime(t.createdAt)} · آخر تعديل ${MO.formatDateTime(t.updatedAt)}` + (F.base && t.updatedAt !== F.base.updatedAt ? ' · تنبيه: عُدّل البلاغ من نافذة أخرى بعد فتحه' : '')
      : 'الحقول المعلّمة بـ * مطلوبة. التفاصيل الاختيارية في الأقسام القابلة للفتح.';
  }
  function markDirty() { if (F.active) F.dirty = true; }
  $('ticketForm').addEventListener('input', markDirty);
  $('ticketForm').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submitForm('save'); return; }
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'file' && !e.defaultPrevented) e.preventDefault();
  });
  function confirmLeaveForm() {
    if (S.screen !== 'form' || !F.dirty) return true;
    if (confirm('لديك تغييرات غير محفوظة في النموذج. هل تريد تركها؟')) { F.dirty = false; F.active = false; return true; }
    return false;
  }
  window.addEventListener('beforeunload', (e) => { if ((F.dirty && S.screen === 'form') || F.saving) { e.preventDefault(); e.returnValue = ''; } });
  $('btnCancel').onclick = () => { if (!F.dirty || confirm('تجاهل التغييرات غير المحفوظة؟')) { F.dirty = false; F.active = false; go(S.prevScreen || 'today', { force: true }); } };

  function clearErrors() { document.querySelectorAll('#ticketForm .err').forEach((p) => (p.textContent = '')); document.querySelectorAll('#ticketForm [aria-invalid]').forEach((x) => x.removeAttribute('aria-invalid')); $('formAlert').hidden = true; }
  function setFieldError(field, msg) {
    const p = $('e-' + field); if (p) p.textContent = msg || '';
    const inp = $('f-' + field);
    if (inp) { if (msg) { inp.setAttribute('aria-invalid', 'true'); inp.setAttribute('aria-describedby', 'e-' + field); } else inp.removeAttribute('aria-invalid'); }
  }
  function showErrors(errors) {
    let first = null;
    for (const [f, m] of Object.entries(errors)) { setFieldError(f, m); if (!first) first = f; }
    if (first) {
      const inp = $('f-' + first) || $('f-files');
      const det = inp && inp.closest('details'); if (det) det.open = true;
      if (inp) inp.focus();
    }
  }
  function formAlert(msg) { const a = $('formAlert'); a.textContent = msg; a.hidden = !msg; if (msg) a.scrollIntoView({ block: 'center', behavior: 'smooth' }); }

  // الصور قبل الحفظ
  $('f-files').addEventListener('change', async (e) => {
    const files = [...e.target.files]; e.target.value = '';
    const rejected = [];
    for (const file of files) {
      if (F.newFiles.length + F.existing.length - F.remove.size >= MO.MAX_IMAGES_PER_TICKET) { rejected.push(`الحد الأقصى ${MO.MAX_IMAGES_PER_TICKET} صورة للبلاغ.`); break; }
      try { const kind = await MO.checkImage(file); const id = MO.uid().replace(/-/g, '').slice(0, 20); F.newFiles.push({ id, file, ...kind, url: URL.createObjectURL(file) }); }
      catch (err) { rejected.push(err.message); }
    }
    setFieldError('attachments', rejected.length ? 'رُفض: ' + rejected.join(' ') : '');
    if (files.length > rejected.length) markDirty();
    drawThumbs();
  });
  async function drawThumbs() {
    const box = $('formThumbs');
    const parts = [];
    for (const a of F.existing) {
      const removed = F.remove.has(a.id);
      parts.push(`<div class="thumb ${removed ? 'removed' : ''}" data-ex="${esc(a.id)}"><img alt="${esc(a.name)}" data-path="${esc(a.path)}"><div class="cap">${esc(a.name)}</div><button type="button" class="x" data-rmex="${esc(a.id)}">${removed ? 'تراجع' : 'إزالة'}</button></div>`);
    }
    for (const f of F.newFiles) parts.push(`<div class="thumb"><img src="${f.url}" alt="${esc(f.file.name)}"><div class="cap">جديدة · ${esc(f.file.name)}</div><button type="button" class="x" data-rmnew="${esc(f.id)}" aria-label="إزالة الصورة">✕</button></div>`);
    box.innerHTML = parts.join('');
    const count = F.existing.length - F.remove.size + F.newFiles.length;
    $('filesCount').textContent = count ? `(${count} صورة)` : '';
    for (const img of box.querySelectorAll('img[data-path]')) {
      try { const file = await S.store.readAttachment(img.dataset.path); const u = URL.createObjectURL(file); F.urls.push(u); img.src = u; } catch (e) { img.closest('.thumb').classList.add('missing'); img.replaceWith(Object.assign(document.createElement('span'), { textContent: 'الصورة غير موجودة' })); }
    }
  }
  $('formThumbs').addEventListener('click', (e) => {
    const n = e.target.closest('[data-rmnew]');
    if (n) { const i = F.newFiles.findIndex((f) => f.id === n.dataset.rmnew); if (i >= 0) { URL.revokeObjectURL(F.newFiles[i].url); F.newFiles.splice(i, 1); } markDirty(); drawThumbs(); return; }
    const x = e.target.closest('[data-rmex]');
    if (x) { const id = x.dataset.rmex; if (F.remove.has(id)) F.remove.delete(id); else F.remove.add(id); markDirty(); drawThumbs(); }
  });

  function collect() {
    const c = F.combos;
    const input = {};
    for (const f of Object.keys(c)) input[f] = c[f].value || '';
    input.reportedAt = $('f-reportedAt').value; input.dueAt = $('f-dueAt').value; input.closedAt = $('f-closedAt').disabled ? '' : $('f-closedAt').value;
    for (const k of TEXT) input[k] = $('f-' + k).value;
    if (F.ticketId) { input.id = F.ticketId; input.baseUpdatedAt = F.base.updatedAt; }
    const used = new Set(Object.values(input).filter((x) => typeof x === 'string' && x.startsWith('new:')));
    for (const id of [...used]) { const p = F.pending.get(id); if (p && p.parentId && p.parentId.startsWith('new:')) used.add(p.parentId); if (p && p.brandId && p.brandId.startsWith('new:')) used.add(p.brandId); }
    input.pendingItems = [...F.pending.values()].filter((p) => used.has(p.tempId));
    input.addAttachments = F.newFiles.map((f) => ({ id: f.id, path: `${MO.UPLOADS_DIR}/${f.id}.${f.ext}`, name: f.file.name.slice(0, 200), type: f.type, size: f.file.size }));
    input.removeAttachments = [...F.remove];
    return input;
  }
  function setSaving(on) {
    F.saving = on;
    $('btnSave').disabled = on; $('btnSaveAdd').disabled = on;
    $('btnSave').textContent = on ? 'جارٍ الحفظ…' : 'حفظ البلاغ';
  }
  $('ticketForm').addEventListener('submit', (e) => { e.preventDefault(); submitForm(e.submitter && e.submitter.value === 'save-add' ? 'save-add' : 'save'); });
  async function submitForm(kind) {
    if (F.saving) return;
    // أنهِ أي قائمة مفتوحة قبل القراءة
    for (const c of Object.values(F.combos)) if (document.activeElement === c.input) { c.input.blur(); c.resolve(); }
    clearErrors();
    const input = collect();
    const comboErr = [...document.querySelectorAll('#ticketForm .err')].find((p) => p.textContent);
    const pre = data() ? MO.validateTicketInput(data(), input, now(), F.ticketId ? ticketById(F.ticketId) : null) : {};
    for (const [f, c] of Object.entries(F.combos)) if (!c.value && c.input.value.trim()) pre[f] = pre[f] || 'اختر من القائمة أو اختر «＋ إضافة».';
    if (Object.keys(pre).length || comboErr) { showErrors(pre); formAlert('لم يُحفظ البلاغ: راجع الحقول المظللة.'); return; }
    setSaving(true);
    const files = F.newFiles.map((f, i) => ({ path: input.addAttachments[i].path, blob: f.file }));
    try {
      const { ticket } = await commit((d) => MO.applyTicketSave(d, input, { now: now() }), files);
      const keep = kind === 'save-add' ? { regionId: ticket.regionId, branchId: ticket.branchId, brandId: ticket.brandId } : null;
      showSaved(ticket, !!F.ticketId);
      F.dirty = false;
      if (keep) { openForm(null, true, keep); $('f-categoryId').focus(); }
      else { F.active = false; setSaving(false); go(S.prevScreen || 'today', { force: true }); }
    } catch (err) {
      setSaving(false);
      if (err.errors) { showErrors(err.errors); formAlert('لم يُحفظ البلاغ: راجع الحقول المظللة.'); }
      else formAlert(err.message || String(err));
      if (err.code === 'nostore' || err.code === 'perm') renderChrome();
    }
  }
  function showSaved(t, edited) {
    const bar = $('savedBar');
    bar.innerHTML = `<span>✓ تم ${edited ? 'حفظ تعديل' : 'حفظ'} البلاغ ${S.mode === 'demo' ? '(عرض توضيحي، لا يُحفظ على القرص)' : 'في المجلد'}:</span> <b class="id">${esc(t.id)}</b>
      <button type="button" class="btn small primary" data-copy="${esc(t.id)}">نسخ الرقم</button><button type="button" class="btn small" data-copymsg="${esc(t.id)}">نسخ رسالة واتساب</button>
      <button type="button" class="btn small" data-open="${esc(t.id)}">عرض البلاغ</button><button type="button" class="btn small ghost" data-dismiss>✕</button>`;
    bar.hidden = false;
  }
  $('savedBar').addEventListener('click', (e) => {
    const c = e.target.closest('[data-copy]'); if (c) copyText(c.dataset.copy);
    const m = e.target.closest('[data-copymsg]'); if (m) copyText(whatsappText(ticketById(m.dataset.copymsg)));
    if (e.target.closest('[data-dismiss]')) $('savedBar').hidden = true;
  });

  /* ---------- ٣. سجل البلاغات ---------- */
  function fillSelect(sel, items, allLabel = 'الكل') {
    const old = sel.value;
    sel.innerHTML = `<option value="">${esc(allLabel)}</option>` + items.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
    if ([...sel.options].some((o) => o.value === old)) sel.value = old;
  }
  const listPairs = (kind, filter) => data().lists[kind].filter((x) => !filter || filter(x)).slice().sort((a, b) => a.name.localeCompare(b.name, 'ar')).map((x) => [x.id, x.name + (x.active === false ? ' (معطّل)' : '')]);
  function logFiltered() {
    const q = MO.normName($('q-text').value);
    const f = Object.fromEntries(['regionId', 'branchId', 'brandId', 'status', 'priority', 'categoryId'].map((k) => [k, $('q-' + k).value]));
    const from = $('q-from').value, to = $('q-to').value;
    return data().tickets.filter((t) => {
      for (const [k, v] of Object.entries(f)) if (v && t[k] !== v) return false;
      const day = MO.riyadhDate(t.reportedAt);
      if (from && day < from) return false;
      if (to && day > to) return false;
      if (q) {
        const hay = MO.normName([t.id, name('branches', t.branchId), name('equipment', t.equipmentId), t.description, t.assetNo, name('regions', t.regionId), name('brands', t.brandId), t.reporter].join(' '));
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => Date.parse(b.reportedAt) - Date.parse(a.reportedAt));
  }
  function renderLog() {
    fillSelect($('q-regionId'), listPairs('regions'));
    fillSelect($('q-branchId'), listPairs('branches', (b) => !$('q-regionId').value || b.regionId === $('q-regionId').value));
    fillSelect($('q-brandId'), listPairs('brands'));
    fillSelect($('q-status'), MO.STATUSES.map((s) => [s, s]));
    fillSelect($('q-priority'), MO.PRIORITIES.map((s) => [s, s]));
    fillSelect($('q-categoryId'), listPairs('categories'));
    const list = logFiltered();
    $('logCount').textContent = `${list.length} من ${data().tickets.length} بلاغ`;
    $('logTable').innerHTML = ticketTable(list, [['id', 'رقم البلاغ'], ['reported', 'وقت الورود'], ['branch', 'الفرع'], ['equipment', 'المعدة'], ['desc', 'وصف العطل'],
      ['priority', 'الأولوية'], ['status', 'الحالة'], ['owner', 'المسؤول'], ['cost', 'التكلفة'], ['files', 'الصور']], data().tickets.length ? 'لا توجد بلاغات مطابقة للبحث والفلاتر.' : 'لا توجد بلاغات بعد. اضغط «تسجيل بلاغ».');
  }
  $('logFilters').addEventListener('input', (e) => { if (e.target.id === 'q-regionId') $('q-branchId').value = ''; renderLog(); });
  $('logReset').onclick = () => { $('logFilters').querySelectorAll('input,select').forEach((x) => (x.value = '')); renderLog(); };
  $('logExport').onclick = () => exportTickets(logFiltered(), 'سجل-البلاغات-' + todayStr() + '.xlsx', $('logExport'));

  /* ---------- Excel ---------- */
  const XL_COLS = [
    ['رقم البلاغ', 14, (t) => t.id], ['وقت ورود البلاغ', 18, (t) => MO.excelDate(t.reportedAt), 'dt'], ['المنطقة', 12, (t) => name('regions', t.regionId)],
    ['الفرع', 18, (t) => name('branches', t.branchId)], ['العلامة التجارية', 14, (t) => name('brands', t.brandId)], ['مُرسل البلاغ', 14, (t) => t.reporter],
    ['تصنيف المعدة', 14, (t) => name('categories', t.categoryId)], ['المعدة', 16, (t) => name('equipment', t.equipmentId)], ['رقم المعدة', 12, (t) => t.assetNo],
    ['وصف العطل', 40, (t) => t.description], ['الأولوية', 9, (t) => t.priority], ['الحالة', 13, (t) => t.status], ['سبب الانتظار', 12, (t) => name('waiting', t.waitingId)],
    ['المسؤول', 14, (t) => name('owners', t.ownerId)], ['جهة الصيانة', 14, (t) => name('vendors', t.vendorId)], ['الإجراء القادم', 24, (t) => t.nextAction],
    ['موعد المتابعة', 18, (t) => MO.excelDate(t.dueAt), 'dt'], ['الإجراء المنفّذ', 28, (t) => t.actionTaken], ['التكلفة (ريال)', 13, (t) => t.cost, 'money'],
    ['وقت الإغلاق', 18, (t) => MO.excelDate(t.closedAt), 'dt'], ['عدد الصور', 9, (t) => t.attachments.length, 'int'], ['ملاحظات داخلية', 28, (t) => t.notes],
    ['أُنشئ السجل', 18, (t) => MO.excelDate(t.createdAt), 'dt'], ['آخر تعديل', 18, (t) => MO.excelDate(t.updatedAt), 'dt'],
  ];
  const XL_FMT = { dt: 'yyyy-mm-dd hh:mm', money: '#,##0.00', int: '0' };
  async function excel() { await loadScript('app/lib/exceljs.min.js', () => !!window.ExcelJS); return window.ExcelJS; }
  function styleHeader(ws) {
    const r = ws.getRow(1); r.font = { bold: true, color: { argb: 'FFFFFFFF' } }; r.alignment = { vertical: 'middle', wrapText: true };
    r.eachCell((c) => (c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF13304D' } })); r.height = 22;
  }
  function addTicketSheet(wb, title, list, extra = []) {
    const ws = wb.addWorksheet(title, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
    const cols = XL_COLS.concat(extra);
    ws.columns = cols.map(([h, w, , f]) => ({ header: h, width: w, style: f ? { numFmt: XL_FMT[f] } : {} }));
    for (const t of list) ws.addRow(cols.map(([, , fn]) => { const v = fn(t); return v === '' || v === undefined ? null : v; }));
    styleHeader(ws);
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
    ws.getColumn(10).alignment = { wrapText: true, vertical: 'top' };
    return ws;
  }
  async function saveWorkbook(wb, filename) {
    const buf = await wb.xlsx.writeBuffer();
    download(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename);
  }
  async function exportTickets(list, filename, btn) {
    if (btn) btn.disabled = true;
    try {
      const X = await excel(); const wb = new X.Workbook(); wb.creator = 'مكتب الصيانة'; wb.created = now();
      addTicketSheet(wb, 'البلاغات', list);
      await saveWorkbook(wb, filename);
      toast(`صُدّر ${list.length} بلاغ إلى Excel`);
    } catch (e) { alert('تعذر إنشاء ملف Excel: ' + (e.message || e)); }
    finally { if (btn) btn.disabled = false; }
  }

  /* ---------- ٤. القوائم المرجعية ---------- */
  const usage = (kind, id) => { const field = Object.keys(MO.TICKET_LIST_FIELDS).find((f) => MO.TICKET_LIST_FIELDS[f] === kind); return data().tickets.filter((t) => t[field] === id).length; };
  function renderLists() {
    const d = data();
    $('listKinds').innerHTML = Object.entries(MO.LIST_KINDS).map(([k, m]) => `<button type="button" data-kind="${k}" aria-pressed="${S.listKind === k}"><span>${esc(m.label)}</span><small class="muted">${d.lists[k].filter((x) => x.active !== false).length}</small></button>`).join('') +
      '<button type="button" data-kind="fixed" aria-pressed="' + (S.listKind === 'fixed') + '"><span>الأولويات والحالات</span></button>';
    if (S.listKind === 'fixed') {
      $('listPanel').innerHTML = `<h3>الأولويات والحالات</h3><p class="muted">هذه القيم ثابتة لأن لوحة المتابعة والتقرير يعتمدان عليها.</p><p><b>الأولويات:</b> ${MO.PRIORITIES.map(prioTag).join(' ')}</p><p><b>الحالات:</b> ${MO.STATUSES.map((s) => `<span class="tag none">${esc(s)}</span>`).join(' ')}</p><p class="muted">عند اختيار «بانتظار إجراء» يطلب النموذج سبب الانتظار. يدخل «موافقة» و«عرض سعر» في قرارات المدير بالتقرير.</p>`;
      return;
    }
    const kind = S.listKind, meta = MO.LIST_KINDS[kind];
    const q = MO.normName(S.listQuery || '');
    const parentSel = (field, kindP, val, required, id) => `<select id="${id}" ${required ? 'required' : ''}><option value="">${required ? '— اختر —' : '— بدون —'}</option>${listPairs(kindP, (x) => x.active !== false || x.id === val).map(([v, l]) => `<option value="${esc(v)}" ${v === val ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    const extraHead = kind === 'branches' ? '<th>المنطقة</th><th>العلامة</th>' : kind === 'equipment' ? '<th>التصنيف</th>' : '';
    const items = d.lists[kind].filter((x) => !q || MO.normName(x.name).includes(q)).slice().sort((a, b) => (a.active === false) - (b.active === false) || a.name.localeCompare(b.name, 'ar'));
    const rows = items.map((x) => {
      if (S.editingItem === x.id) {
        return `<tr data-item="${esc(x.id)}"><td><input type="text" id="li-name" value="${esc(x.name)}" maxlength="120"></td>${kind === 'branches' ? `<td>${parentSel('regionId', 'regions', x.regionId, true, 'li-parent')}</td><td>${parentSel('brandId', 'brands', x.brandId, false, 'li-brand')}</td>` : kind === 'equipment' ? `<td>${parentSel('categoryId', 'categories', x.categoryId, false, 'li-parent')}</td>` : ''}
          <td>${x.active === false ? '<span class="tag off">معطّل</span>' : '<span class="tag done">مفعّل</span>'}</td><td class="num">${usage(kind, x.id)}</td><td class="actions"><button type="button" class="btn small primary" data-li-save="${esc(x.id)}">حفظ</button><button type="button" class="btn small" data-li-cancel>إلغاء</button></td></tr>`;
      }
      return `<tr data-item="${esc(x.id)}"><td>${esc(x.name)}</td>${kind === 'branches' ? `<td>${esc(name('regions', x.regionId))}</td><td>${esc(name('brands', x.brandId)) || '—'}</td>` : kind === 'equipment' ? `<td>${esc(name('categories', x.categoryId)) || '—'}</td>` : ''}
        <td>${x.active === false ? '<span class="tag off">معطّل</span>' : '<span class="tag done">مفعّل</span>'}</td><td class="num">${usage(kind, x.id)}</td>
        <td class="actions"><button type="button" class="btn small" data-li-edit="${esc(x.id)}">تعديل</button><button type="button" class="btn small ${x.active === false ? '' : 'danger'}" data-li-toggle="${esc(x.id)}">${x.active === false ? 'تفعيل' : 'تعطيل'}</button></td></tr>`;
    }).join('');
    const searchVal = S.listQuery || '';
    $('listPanel').innerHTML = `<h3>${esc(meta.label)}</h3>
      <form class="addform" id="addItem" novalidate>
        <label>اسم ${esc(meta.item)} الجديد<input type="text" id="ai-name" maxlength="120" required></label>
        ${kind === 'branches' ? `<label>المنطقة<span class="req">*</span>${parentSel('regionId', 'regions', '', true, 'ai-parent')}</label><label>العلامة التجارية${parentSel('brandId', 'brands', '', false, 'ai-brand')}</label>` : kind === 'equipment' ? `<label>التصنيف${parentSel('categoryId', 'categories', '', false, 'ai-parent')}</label><span></span>` : '<span></span><span></span>'}
        <button type="submit" class="btn primary">إضافة</button>
      </form>
      <p class="err" id="listErr" role="alert"></p>
      <label class="muted">بحث في القائمة <input type="search" id="listSearch" value="${esc(searchVal)}" placeholder="اكتب جزءًا من الاسم"></label>
      <div class="tablewrap" style="margin-top:8px"><table><thead><tr><th>الاسم</th>${extraHead}<th>الحالة</th><th>البلاغات</th><th>إجراء</th></tr></thead><tbody>${rows || `<tr><td colspan="6" class="empty">لا توجد عناصر${q ? ' مطابقة' : ''}. أضف أول ${esc(meta.item)} من النموذج أعلاه.</td></tr>`}</tbody></table></div>`;
  }
  $('listKinds').addEventListener('click', (e) => { const b = e.target.closest('[data-kind]'); if (!b) return; S.listKind = b.dataset.kind; S.editingItem = null; S.listQuery = ''; renderLists(); });
  async function listCommit(fn, okMsg) {
    $('listErr').textContent = '';
    try { await commit((d) => fn(d, now().toISOString())); S.editingItem = null; renderLists(); toast(okMsg); return true; }
    catch (e) { renderLists(); $('listErr').textContent = e.message; return false; }
  }
  $('listPanel').addEventListener('submit', async (e) => {
    if (e.target.id !== 'addItem') return;
    e.preventDefault();
    const kind = S.listKind, meta = MO.LIST_KINDS[kind];
    const input = { name: $('ai-name').value };
    if (meta.parentField) input[meta.parentField] = $('ai-parent').value;
    if (kind === 'branches') input.brandId = $('ai-brand').value;
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
    const ok = await listCommit((d, iso) => MO.upsertListItem(d, kind, input, iso), `أُضيف «${input.name.trim()}» إلى ${meta.label}`);
    if (!ok) { const keep = input; $('ai-name').value = keep.name; if (meta.parentField) $('ai-parent').value = keep[meta.parentField] || ''; if (kind === 'branches') $('ai-brand').value = keep.brandId || ''; }
    $('ai-name').focus();
  });
  $('listPanel').addEventListener('input', (e) => {
    if (e.target.id !== 'listSearch') return;
    S.listQuery = e.target.value; renderLists();
    const box = $('listSearch'); box.focus(); box.setSelectionRange(box.value.length, box.value.length);
  });
  $('listPanel').addEventListener('click', (e) => {
    const kind = S.listKind, meta = MO.LIST_KINDS[kind];
    const ed = e.target.closest('[data-li-edit]'); if (ed) { S.editingItem = ed.dataset.liEdit; renderLists(); $('li-name').focus(); return; }
    if (e.target.closest('[data-li-cancel]')) { S.editingItem = null; renderLists(); return; }
    const sv = e.target.closest('[data-li-save]');
    if (sv) {
      const input = { id: sv.dataset.liSave, name: $('li-name').value };
      if (meta.parentField) input[meta.parentField] = $('li-parent').value;
      if (kind === 'branches') input.brandId = $('li-brand').value;
      listCommit((d, iso) => MO.upsertListItem(d, kind, input, iso), 'حُفظ التعديل');
      return;
    }
    const tg = e.target.closest('[data-li-toggle]');
    if (tg) {
      const it = MO.listItem(data(), kind, tg.dataset.liToggle);
      const active = it.active === false;
      listCommit((d, iso) => { const x = MO.listItem(d, kind, it.id); const input = { id: x.id, name: x.name, active, brandId: x.brandId }; if (meta.parentField) input[meta.parentField] = x[meta.parentField]; return MO.upsertListItem(d, kind, input, iso); }, active ? `فُعّل «${it.name}»` : `عُطّل «${it.name}» — يبقى ظاهرًا في البلاغات القديمة`);
    }
  });

  /* ---------- ٥. التقرير الأسبوعي ---------- */
  function reportOpts() { return { start: $('r-start').value, end: $('r-end').value, regionId: $('r-regionId').value, branchId: $('r-branchId').value }; }
  function scopeLabel(o) { return o.branchId ? 'الفرع: ' + name('branches', o.branchId) : o.regionId ? 'المنطقة: ' + name('regions', o.regionId) + ' (كل فروعها)' : 'كل المناطق والفروع'; }
  function setWeek() { $('r-end').value = todayStr(); $('r-start').value = MO.addDays(todayStr(), -6); }
  setWeek();
  let lastReport = null;
  function renderReport() {
    fillSelect($('r-regionId'), listPairs('regions'), 'كل المناطق');
    fillSelect($('r-branchId'), listPairs('branches', (b) => !$('r-regionId').value || b.regionId === $('r-regionId').value), 'كل الفروع');
    const o = reportOpts();
    let r;
    try { r = MO.buildReport(data(), o, now()); } catch (e) { $('reportBody').innerHTML = `<p class="alert">${esc(e.message)}</p>`; lastReport = null; return; }
    lastReport = { r, o };
    const small = (list, cols, empty) => ticketTableStatic(list, cols, empty);
    const startTxt = MO.formatLongDate(MO.dayStartMs(o.start) + 12 * 3600e3), endTxt = MO.formatLongDate(MO.dayStartMs(o.end) + 12 * 3600e3);
    $('reportBody').innerHTML = `
      <section class="panel"><div class="rep-head"><div><h2>التقرير الأسبوعي للصيانة</h2>
        <p class="rep-meta"><b>الفترة:</b> من ${esc(startTxt)} إلى ${esc(endTxt)} · <b>النطاق:</b> ${esc(scopeLabel(o))}</p></div>
        <p class="rep-meta">أُعد في ${esc(MO.formatDateTime(now()))} بتوقيت الرياض${S.mode === 'demo' ? ' · <b>بيانات توضيحية</b>' : ''}</p></div>
        <div class="rep-cards">
          <div class="card">مفتوحة بداية الفترة<strong>${r.opening.length}</strong></div>
          <div class="card">جديدة خلال الفترة<strong>${r.fresh.length}</strong></div>
          <div class="card">مُنجزة<strong>${r.done.length}</strong></div>
          <div class="card">ملغاة<strong>${r.cancelled.length}</strong></div>
          <div class="card">أعيد فتحها<strong>${r.reopened.length}</strong></div>
          <div class="card late">متبقية نهاية الفترة<strong>${r.remaining.length}</strong></div>
        </div>
        <p class="note">الجديدة حسب وقت ورود البلاغ. الإنجاز والإلغاء وإعادة الفتح حسب سجل تغيّر الحالة. الرصيد عند بداية الفترة ونهايتها حسب حالة كل بلاغ في تلك اللحظة: مفتوحة البداية ${r.opening.length} + الجديدة ${r.fresh.length} − المنجزة ${r.done.length} − الملغاة ${r.cancelled.length} + المعاد فتحها ${r.reopened.length} = المتبقية ${r.remaining.length}${r.balanced ? '' : ' (الفرق بسبب تغيير بين «تم الإنجاز» و«ملغي» خلال الفترة)'}.</p>
      </section>
      <div class="two">
        <section class="panel"><h3>التكاليف</h3>
          <p>إجمالي تكلفة البلاغات المُنجزة المسجلة تكلفتها: <b class="num">${esc(MO.formatMoney(r.costTotal))} ريال</b> (${r.costCount} بلاغ)</p>
          <p>${r.costMissing.length ? `<span class="tag late">${r.costMissing.length} بلاغ مُنجز يحتاج استكمال التكلفة</span> ${r.costMissing.slice(0, 8).map((t) => `<span class="id">${esc(t.id)}</span>`).join('، ')}` : 'كل البلاغات المُنجزة في الفترة مسجلة التكلفة.'}</p>
        </section>
        <section class="panel"><h3>الأكثر تكرارًا للأعطال خلال الفترة</h3>
          ${r.fresh.length ? `<div class="two"><div>${rankTable(r.topBranches, 'الفرع')}</div><div>${rankTable(r.topEquipment, 'المعدة')}</div></div>` : '<p class="empty">لا توجد بلاغات جديدة في الفترة.</p>'}
        </section>
      </div>
      <section class="panel"><h3>البلاغات المتأخرة وأسباب التأخير <span class="tag none">حسب الوضع الحالي</span></h3>
        ${small(r.overdueNow.slice(0, 15), [['id', 'رقم البلاغ'], ['branch', 'الفرع'], ['equipment', 'المعدة'], ['priority', 'الأولوية'], ['status', 'الحالة / سبب الانتظار'], ['next', 'الإجراء القادم'], ['due', 'موعد المتابعة']], 'لا توجد بلاغات متأخرة حاليًا.')}
        ${r.overdueNow.length > 15 ? `<p class="note">و${r.overdueNow.length - 15} بلاغًا متأخرًا آخر في ملف Excel.</p>` : ''}
      </section>
      <section class="panel"><h3>القرارات المطلوبة من المدير <span class="tag none">حسب الوضع الحالي</span></h3>
        ${small(r.decisions, [['id', 'رقم البلاغ'], ['branch', 'الفرع'], ['equipment', 'المعدة'], ['status', 'المطلوب'], ['next', 'الإجراء المطلوب'], ['cost', 'المبلغ (ريال)']], 'لا توجد بلاغات بانتظار موافقة أو عرض سعر.')}
      </section>
      <p class="note">القوائم المعلّمة «حسب الوضع الحالي» تعكس حالة البلاغات وقت إعداد التقرير، لا وقت نهاية الفترة. الأرقام من البيانات المحفوظة فقط.</p>`;
  }
  function rankTable(rows, label) { return `<table><thead><tr><th>${esc(label)}</th><th>عدد البلاغات</th></tr></thead><tbody>${rows.map((x) => `<tr><td>${esc(x.name)}</td><td class="num">${x.count}</td></tr>`).join('')}</tbody></table>`; }
  function ticketTableStatic(list, cols, empty) {
    if (!list.length) return `<p class="empty">${esc(empty)}</p>`;
    return '<div class="tablewrap"><table><thead><tr>' + cols.map((c) => `<th>${esc(c[1])}</th>`).join('') + '</tr></thead><tbody>' +
      list.map((t) => '<tr>' + cols.map((c) => `<td>${c[0] === 'cost' ? (t.cost == null ? 'غير محدد' : esc(MO.formatMoney(t.cost))) : cell(t, c[0])}</td>`).join('') + '</tr>').join('') + '</tbody></table></div>';
  }
  ['r-start', 'r-end', 'r-branchId'].forEach((id) => $(id).addEventListener('change', renderReport));
  $('r-regionId').addEventListener('change', () => { $('r-branchId').value = ''; renderReport(); });
  $('r-week').onclick = () => { setWeek(); renderReport(); };
  $('r-print').onclick = () => { renderReport(); if (lastReport) window.print(); };
  $('r-export').onclick = async () => {
    renderReport(); if (!lastReport) return;
    const { r, o } = lastReport; const btn = $('r-export'); btn.disabled = true;
    try {
      const X = await excel(); const wb = new X.Workbook(); wb.creator = 'مكتب الصيانة'; wb.created = now();
      const ws = wb.addWorksheet('الملخص', { views: [{ rightToLeft: true }] });
      ws.columns = [{ width: 44 }, { width: 22 }, { width: 22 }, { width: 22 }];
      const title = ws.addRow(['التقرير الأسبوعي للصيانة']); title.font = { bold: true, size: 14, color: { argb: 'FF13304D' } };
      const dRow = (label, v, fmtCode) => { const row = ws.addRow([label, v]); if (fmtCode) row.getCell(2).numFmt = fmtCode; row.getCell(1).font = { bold: true }; return row; };
      dRow('بداية الفترة', MO.excelDate(MO.dayStartMs(o.start)), 'yyyy-mm-dd'); dRow('نهاية الفترة', MO.excelDate(MO.dayStartMs(o.end)), 'yyyy-mm-dd');
      dRow('النطاق', scopeLabel(o)); dRow('أُعد في (بتوقيت الرياض)', MO.excelDate(now()), 'yyyy-mm-dd hh:mm');
      ws.addRow([]);
      const h = ws.addRow(['المؤشر', 'العدد']); h.font = { bold: true };
      [['مفتوحة بداية الفترة', r.opening.length], ['جديدة خلال الفترة', r.fresh.length], ['مُنجزة', r.done.length], ['ملغاة', r.cancelled.length], ['أعيد فتحها', r.reopened.length], ['متبقية نهاية الفترة', r.remaining.length]]
        .forEach(([a, b]) => ws.addRow([a, b]));
      ws.addRow([]);
      dRow('إجمالي تكلفة المُنجز المسجلة تكلفته (ريال)', r.costTotal, '#,##0.00'); dRow('عدد المُنجز المسجلة تكلفته', r.costCount); dRow('عدد المُنجز الذي يحتاج استكمال التكلفة', r.costMissing.length);
      ws.addRow([]);
      const t1 = ws.addRow(['الأكثر تكرارًا — الفروع', 'عدد البلاغات']); t1.font = { bold: true };
      r.topBranches.forEach((x) => ws.addRow([x.name, x.count]));
      ws.addRow([]);
      const t2 = ws.addRow(['الأكثر تكرارًا — المعدات', 'عدد البلاغات']); t2.font = { bold: true };
      r.topEquipment.forEach((x) => ws.addRow([x.name, x.count]));
      ws.addRow([]);
      const t3 = ws.addRow(['القرارات المطلوبة (حسب الوضع الحالي)', 'الفرع', 'الإجراء المطلوب', 'المبلغ (ريال)']); t3.font = { bold: true };
      r.decisions.forEach((t) => { const row = ws.addRow([t.id + ' — ' + (name('waiting', t.waitingId) || ''), name('branches', t.branchId), t.nextAction || '', t.cost]); row.getCell(4).numFmt = '#,##0.00'; });
      ws.addRow([]);
      ws.addRow(['ملاحظة: القرارات والمتأخرات حسب الوضع وقت إعداد التقرير. الجديد حسب وقت الورود، والإنجاز والإلغاء حسب سجل تغيّر الحالة.']);
      const flag = (k) => (x) => (lastFlags.get(x.id) || {})[k] ? 'نعم' : null;
      const lastFlags = new Map(r.related.map((x) => [x.ticket.id, x.flags]));
      addTicketSheet(wb, 'بلاغات التقرير', r.related.map((x) => x.ticket).sort((a, b) => Date.parse(a.reportedAt) - Date.parse(b.reportedAt)), [
        ['مفتوح بداية الفترة', 12, flag('opening')], ['جديد خلال الفترة', 12, flag('new')], ['أُنجز خلال الفترة', 12, flag('done')], ['أُلغي خلال الفترة', 12, flag('cancelled')],
        ['أعيد فتحه خلال الفترة', 12, flag('reopened')], ['متبقٍ نهاية الفترة', 12, flag('remaining')], ['متأخر حاليًا', 11, (t) => (r.overdueNow.includes(t) ? 'نعم' : null)],
      ]);
      await saveWorkbook(wb, `التقرير-الأسبوعي-${o.start}-إلى-${o.end}.xlsx`);
      toast('صُدّر التقرير إلى Excel');
    } catch (e) { alert('تعذر إنشاء ملف Excel: ' + (e.message || e)); }
    finally { btn.disabled = false; }
  };

  /* ---------- بدء التشغيل ---------- */
  setupCombos();
  S.screen = SCREENS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'today';
  if (S.screen === 'form') openForm(null, true);
  init();
  window.__MO_APP = { S, F, connect, commit, go }; // للفحص اليدوي والاختبار فقط
})();
