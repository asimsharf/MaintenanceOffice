const FIELDS = 'id date region branch brand equipment category asset description reporter priority status cost vendor photo owner next due waiting note closed updated'.split(' ');

function setupOffice_() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  PropertiesService.getScriptProperties().setProperty('BOOK', book.getId());
  const sheet = book.getSheetByName('OfficeTickets') || book.insertSheet('OfficeTickets');
  if (!sheet.getLastRow()) {
    sheet.appendRow(FIELDS);
    sheet.setFrozenRows(1);
  }
}

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index').setTitle('مكتب الصيانة');
}

function sheet_() {
  return SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('BOOK')).getSheetByName('OfficeTickets');
}

function listTickets() {
  const rows = sheet_().getDataRange().getDisplayValues().slice(1);
  return rows.filter(row => row[0]).map(row => Object.fromEntries(FIELDS.map((key, i) => [key, row[i]])));
}

function saveTicket(input) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = sheet_();
    const rows = sheet.getDataRange().getDisplayValues();
    const index = input.id ? rows.findIndex((row, i) => i && row[0] === input.id) : -1;
    if (input.id && (index < 0 || rows[index][FIELDS.indexOf('updated')] !== input.updated)) {
      throw new Error('تغير الطلب. حدّث اللوحة قبل الحفظ.');
    }
    if (!input.branch || !input.equipment || !input.description || !/^\d{4}-\d{2}-\d{2}$/.test(input.date) ||
        !['جديد','مجدول','قيد التنفيذ','بانتظار إجراء','تم الإنجاز','ملغي'].includes(input.status)) {
      throw new Error('راجع بيانات الطلب المطلوبة.');
    }
    const now = new Date();
    const today = Utilities.formatDate(now, 'Asia/Riyadh', 'yyyy-MM-dd');
    const previous = index < 0 ? [] : rows[index];
    const terminal = ['تم الإنجاز','ملغي'].includes(input.status);
    const record = {...input, id: index < 0 ? 'M-' + Utilities.getUuid().slice(0, 12) : previous[0],
      updated: now.toISOString(), closed: terminal ? (previous[FIELDS.indexOf('status')] === input.status && previous[FIELDS.indexOf('closed')] || today) : ''};
    const values = FIELDS.map(key => {
      const value = String(record[key] ?? '').trim().slice(0, 4000);
      return /^[=+\-@]/.test(value) ? "'" + value : value;
    });
    const range = sheet.getRange(index < 0 ? rows.length + 1 : index + 1, 1, 1, FIELDS.length);
    range.setNumberFormat('@').setValues([values]);
    SpreadsheetApp.flush();
    return listTickets();
  } finally {
    lock.releaseLock();
  }
}
