/* بيانات توضيحية فقط — تُحمّل عند الضغط على «تجربة ببيانات توضيحية» وتبقى في ذاكرة الصفحة ولا تُكتب على القرص.
 * كل الأسماء هنا وهمية ومعلّمة بكلمة «تجريبي». */
window.MO_DEMO = {
  fill(d, MO, nowDate) {
    const nowMs = nowDate.getTime();
    const H = 3600e3;
    const iso = (ms) => new Date(ms).toISOString();
    const add = (kind, input) => MO.upsertListItem(d, kind, input, iso(nowMs - 30 * 24 * H)).id;
    const r1 = 'r-riyadh';
    const r2 = add('regions', { name: 'المنطقة الشرقية (تجريبي)' });
    const bA = add('brands', { name: 'علامة تجريبية أ' });
    const bB = add('brands', { name: 'علامة تجريبية ب' });
    const br = [
      add('branches', { name: 'فرع تجريبي — الملقا', regionId: r1, brandId: bA }),
      add('branches', { name: 'فرع تجريبي — الياسمين', regionId: r1, brandId: bA }),
      add('branches', { name: 'فرع تجريبي — النرجس', regionId: r1, brandId: bB }),
      add('branches', { name: 'فرع تجريبي — الخبر', regionId: r2, brandId: bB }),
    ];
    const eq = [
      add('equipment', { name: 'ثلاجة عرض (تجريبي)', categoryId: 'c-cooling' }),
      add('equipment', { name: 'مكيف سبليت (تجريبي)', categoryId: 'c-ac' }),
      add('equipment', { name: 'لوحة كهرباء (تجريبي)', categoryId: 'c-electric' }),
      add('equipment', { name: 'مضخة مياه (تجريبي)', categoryId: 'c-plumbing' }),
      add('equipment', { name: 'فرن (تجريبي)', categoryId: 'c-kitchen' }),
    ];
    const cat = ['c-cooling', 'c-ac', 'c-electric', 'c-plumbing', 'c-kitchen'];
    const ow = [add('owners', { name: 'مشرف تجريبي' }), add('owners', { name: 'فني تجريبي' })];
    const ve = [add('vendors', { name: 'مورد تجريبي للتبريد' }), add('vendors', { name: 'مورد تجريبي للكهرباء' })];
    const inp = (ms) => MO.riyadhInput(ms);
    const specs = [
      { b: 0, e: 0, p: 'حرجة', ago: 30, desc: 'ارتفاع حرارة الثلاجة', steps: [[26, 'مجدول', { dueIn: 2, ownerId: ow[1], vendorId: ve[0], nextAction: 'زيارة الفني' }]] },
      { b: 1, e: 1, p: 'عالية', ago: 80, desc: 'ضعف التبريد في الصالة', steps: [[70, 'بانتظار إجراء', { waitingId: 'w-approval', cost: '2400', nextAction: 'اعتماد عرض السعر', dueIn: -20, ownerId: ow[0] }]] },
      { b: 2, e: 3, p: 'عادية', ago: 120, desc: 'انخفاض ضغط المياه', steps: [[100, 'بانتظار إجراء', { waitingId: 'w-parts', nextAction: 'متابعة وصول القطعة', dueIn: 30, vendorId: ve[1] }]] },
      { b: 0, e: 4, p: 'عادية', ago: 150, desc: 'الفرن لا يصل للحرارة المطلوبة', steps: [[140, 'قيد التنفيذ', {}], [100, 'تم الإنجاز', { cost: '380', actionTaken: 'تغيير الحساس' }]] },
      { b: 3, e: 2, p: 'حرجة', ago: 60, desc: 'انقطاع كهرباء جزئي', steps: [[50, 'تم الإنجاز', { cost: '0', actionTaken: 'إعادة ضبط القاطع' }]] },
      { b: 1, e: 0, p: 'عادية', ago: 200, desc: 'صوت مرتفع من الضاغط', steps: [[180, 'ملغي', { notes: 'البلاغ مكرر' }]] },
      { b: 2, e: 1, p: 'عالية', ago: 100, desc: 'تسريب ماء من المكيف', steps: [[90, 'تم الإنجاز', { actionTaken: 'تنظيف التصريف' }], [40, 'قيد التنفيذ', { nextAction: 'عاد التسريب — زيارة ثانية', dueIn: 4 }]] },
      { b: 3, e: 3, p: 'عادية', ago: 4, desc: 'المضخة تفصل كل فترة', steps: [] },
      { b: 0, e: 2, p: 'عادية', ago: 10, desc: 'إضاءة اللوحة الخارجية لا تعمل', steps: [[6, 'مجدول', { dueIn: 1, ownerId: ow[1] }]] },
    ];
    for (const s of specs) {
      const reported = nowMs - s.ago * H;
      const base = { regionId: d.lists.branches.find((x) => x.id === br[s.b]).regionId, branchId: br[s.b], brandId: d.lists.branches.find((x) => x.id === br[s.b]).brandId,
        categoryId: cat[s.e], equipmentId: eq[s.e], description: s.desc + ' (بلاغ تجريبي)', priority: s.p, status: 'جديد', reportedAt: inp(reported), reporter: 'مدير الفرع (تجريبي)' };
      let { ticket } = MO.applyTicketSave(d, base, { now: new Date(reported + 10 * 60e3) });
      let cur = { ...base };
      for (const [agoH, status, extra] of s.steps) {
        const at = nowMs - agoH * H;
        const { dueIn, ...rest } = extra;
        cur = { ...cur, ...rest, status, id: ticket.id, baseUpdatedAt: ticket.updatedAt, dueAt: dueIn !== undefined ? inp(nowMs + dueIn * H) : cur.dueAt, closedAt: MO.TERMINAL.includes(status) ? inp(at) : '' };
        ({ ticket } = MO.applyTicketSave(d, cur, { now: new Date(at) }));
      }
    }
    return {};
  },
};
