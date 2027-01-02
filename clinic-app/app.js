/* ===== عيادتي — تطبيق إدارة العيادة ===== */
(function () {
'use strict';

var CFG = window.APP_CONFIG || {};
var VERSION = CFG.version || '1.0.0';
var TYPES = ['patients', 'appts', 'visits', 'payments', 'expenses', 'xrays', 'settings'];

var ST = {
  data: { patients: {}, appts: {}, visits: {}, payments: {}, expenses: {}, xrays: {}, settings: {} },
  pending: [],
  cursor: 0,
  device: '',
  pin: '',
  pinSalt: '',
  pinHash: '',
  lastSync: 0,
  online: navigator.onLine !== false,
  syncing: false,
  serverReady: false,
  needSetup: false,
  booted: false,
  error: '',
  cal: null,
  filter: {}
};

/* ---------- IndexedDB ---------- */
var _dbp = null;
function idb() {
  if (_dbp) return _dbp;
  _dbp = new Promise(function (res, rej) {
    var r = indexedDB.open('clinicapp', 2);
    r.onupgradeneeded = function () {
      var db = r.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
    };
    r.onsuccess = function () { res(r.result); };
    r.onerror = function () { rej(r.error); };
  });
  return _dbp;
}
function kvGet(k) {
  return idb().then(function (db) {
    return new Promise(function (res) {
      var q = db.transaction('kv', 'readonly').objectStore('kv').get(k);
      q.onsuccess = function () { res(q.result); };
      q.onerror = function () { res(null); };
    });
  });
}
function kvSet(k, v) {
  return idb().then(function (db) {
    return new Promise(function (res) {
      var q = db.transaction('kv', 'readwrite').objectStore('kv').put(v, k);
      q.onsuccess = function () { res(true); };
      q.onerror = function () { res(false); };
    });
  });
}

function blobGet(k) {
  return idb().then(function (db) {
    return new Promise(function (res) {
      var q = db.transaction('blobs', 'readonly').objectStore('blobs').get(k);
      q.onsuccess = function () { res(q.result || null); };
      q.onerror = function () { res(null); };
    });
  });
}
function blobSet(k, v) {
  return idb().then(function (db) {
    return new Promise(function (res) {
      var q = db.transaction('blobs', 'readwrite').objectStore('blobs').put(v, k);
      q.onsuccess = function () { res(true); };
      q.onerror = function () { res(false); };
    });
  });
}
var _saveT = null;
function save() {
  clearTimeout(_saveT);
  _saveT = setTimeout(function () {
    kvSet('state', {
      data: ST.data, pending: ST.pending, cursor: ST.cursor,
      device: ST.device, lastSync: ST.lastSync, pinSalt: ST.pinSalt, pinHash: ST.pinHash
    });
  }, 250);
}

/* ---------- utils ---------- */
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function num(n) {
  var v = Number(n || 0);
  return v.toLocaleString('en-US');
}
function money(n) {
  var v = Number(n || 0);
  if (Math.round(v) === v) return num(v) + ' ج.م';
  return v.toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' ج.م';
}
function pad(n) { return (n < 10 ? '0' : '') + n; }
function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function todayStr() { return ymd(new Date()); }
function parseYmd(s) { var p = String(s || '').split('-'); return new Date(+p[0], (+p[1] || 1) - 1, +p[2] || 1); }
var AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
var AR_DAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
var AR_DAYS_SHORT = ['أحد', 'اثن', 'ثلا', 'أرب', 'خمي', 'جمع', 'سبت'];
var AR_DAY_LETTERS = ['ح', 'ن', 'ث', 'ر', 'خ', 'ج', 'س'];
function fmtDate(s) {
  if (!s) return '';
  var d = parseYmd(s);
  return d.getDate() + ' ' + AR_MONTHS[d.getMonth()] + ' ' + d.getFullYear();
}
function fmtDateShort(s) {
  if (!s) return '';
  var d = parseYmd(s);
  return d.getDate() + ' ' + AR_MONTHS[d.getMonth()];
}
function dayName(s) { return AR_DAYS[parseYmd(s).getDay()]; }
function fmtTime(t) {
  if (!t) return '';
  var p = String(t).split(':'), h = +p[0], m = p[1] || '00';
  var ap = h < 12 ? 'ص' : 'م';
  var hh = h % 12; if (hh === 0) hh = 12;
  return hh + ':' + m + ' ' + ap;
}
function nowTime() { var d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
function timeAgo(ts) {
  if (!ts) return 'لسه ما حصلتش';
  var s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return 'دلوقتي';
  if (s < 3600) return 'من ' + Math.floor(s / 60) + ' دقيقة';
  if (s < 86400) return 'من ' + Math.floor(s / 3600) + ' ساعة';
  return fmtDate(ymd(new Date(ts)));
}
function toast(msg, bad) {
  var t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast' + (bad ? ' bad' : '');
  clearTimeout(t._t);
  t._t = setTimeout(function () { t.className = 'toast hidden'; }, 2600);
}
async function sha256(s) {
  try {
    var buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return Array.from(new Uint8Array(buf)).map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  } catch (e) { return 'x' + s.length + '_' + s.split('').reduce(function (a, c) { return (a * 31 + c.charCodeAt(0)) % 999999937; }, 7); }
}

/* ---------- data access ---------- */
function all(t) {
  var out = [];
  var b = ST.data[t] || {};
  for (var k in b) { if (b[k] && !b[k]._del) out.push(b[k]); }
  return out;
}
function get(t, id) { var r = (ST.data[t] || {})[id]; return r && !r._del ? r : null; }
function patientName(id) { var p = get('patients', id); return p ? p.name : 'مريض محذوف'; }

function put(t, rec) {
  rec._ts = Date.now();
  rec._dv = ST.device;
  ST.data[t][rec.id] = rec;
  ST.pending.push({ t: t, a: 'set', id: rec.id, r: rec, ts: rec._ts, dv: ST.device });
  save();
  scheduleSync();
  return rec;
}
function drop(t, id) {
  var ts = Date.now();
  ST.data[t][id] = { id: id, _del: 1, _ts: ts, _dv: ST.device };
  ST.pending.push({ t: t, a: 'del', id: id, ts: ts, dv: ST.device });
  save();
  scheduleSync();
}
function settings() {
  var s = get('settings', 'main');
  if (!s) s = {
    id: 'main', fee: 0, hours: '٥ – ١١ مساءً',
    services: [
      { name: 'كشف', price: 50 },
      { name: 'حشو عادي', price: 700 },
      { name: 'تاج زيركون', price: 1400 }
    ]
  };
  return s;
}
function saveSettings(patch) {
  var s = Object.assign({}, settings(), patch, { id: 'main' });
  put('settings', s);
  return s;
}

/* ---------- sync ---------- */
function cmpRow(row, cur) {
  var a = row.ts || 0, b = cur._ts || 0;
  if (a !== b) return a - b;
  return String(row.dv || '') > String(cur._dv || '') ? 1 : -1;
}
function applyRows(rows) {
  (rows || []).forEach(function (row) {
    var t = row.t;
    if (!ST.data[t]) return;
    var cur = ST.data[t][row.id];
    if (row.a === 'del') {
      if (!cur || cmpRow(row, cur) > 0) ST.data[t][row.id] = { id: row.id, _del: 1, _ts: row.ts, _dv: row.dv };
    } else if (row.r) {
      if (!cur || cmpRow(row, cur) > 0) ST.data[t][row.id] = row.r;
    }
  });
}
async function api(body) {
  var url = CFG.api || '';
  if (!/^https?:\/\//.test(url)) throw new Error('الخادم غير مضبوط');
  var payload = Object.assign({ tk: CFG.token || '', pin: ST.pin, dev: ST.device, v: VERSION }, body);
  var res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
    redirect: 'follow'
  });
  if (!res.ok) throw new Error('خطأ في الاتصال (' + res.status + ')');
  var j = await res.json();
  if (j && j.ok === false) { var e = new Error(j.error || 'خطأ'); e.code = j.code; throw e; }
  return j;
}
var _syncTimer = null;
function scheduleSync(delay) {
  clearTimeout(_syncTimer);
  _syncTimer = setTimeout(function () { sync(); }, delay == null ? 1200 : delay);
}
async function sync() {
  if (ST.syncing || !ST.booted) return;
  if (!/^https?:\/\//.test(CFG.api || '')) return;
  if (ST.needSetup) return;
  if (navigator.onLine === false) { setOnline(false); return; }
  ST.syncing = true;
  paintSync();
  try {
    if (ST.pending.length) {
      var pushed = ST.pending.slice(0, 200);
      var r1 = await api({ action: 'push', ops: pushed });
      applyRows(r1.rows);
      if (typeof r1.seq === 'number') ST.cursor = Math.max(ST.cursor, r1.seq);
      ST.pending = ST.pending.slice(pushed.length);
      save();
    }
    var guard = 0;
    do {
      var r2 = await api({ action: 'pull', since: ST.cursor });
      applyRows(r2.rows);
      ST.cursor = r2.seq || ST.cursor;
      var more = r2.more;
    } while (more && ++guard < 12);
    ST.lastSync = Date.now();
    ST.error = '';
    setOnline(true);
  } catch (e) {
    if (e.code === 'pin') { lockNow('الرقم السري اتغير'); }
    else if (e.code === 'locked') { ST.error = 'محاولات كتير غلط — التزامن واقف مؤقتًا'; setOnline(false); }
    else if (e.code === 'forbidden') { ST.error = 'التطبيق مش متزامن مع الخادم (توكن غلط)'; setOnline(false); }
    else { ST.error = e.message || 'فشل الاتصال'; setOnline(false); }
  } finally {
    ST.syncing = false;
    save();
    paintSync();
    if (ST.route) render();
  }
}
function setOnline(v) {
  var changed = ST.online !== v;
  ST.online = v;
  var bar = document.getElementById('offlineBar');
  if (bar) bar.className = 'offline-bar' + (v ? ' hidden' : '');
  if (changed) paintSync();
}
function paintSync() {
  var chip = document.getElementById('syncChip');
  var txt = document.getElementById('syncText');
  if (!chip || !txt) return;
  var pend = ST.pending.length;
  if (!ST.online) { chip.className = 'sync-chip off'; txt.textContent = pend ? 'غير متصل · ' + pend + ' تعديل' : 'غير متصل'; return; }
  if (ST.syncing) { chip.className = 'sync-chip'; txt.textContent = 'بيزامن...'; return; }
  if (pend) { chip.className = 'sync-chip warn'; txt.textContent = pend + ' تعديل هيترفع'; return; }
  chip.className = 'sync-chip';
  txt.textContent = ST.lastSync ? 'متزامن' : 'متصل';
}

/* ---------- sheets ---------- */
function openSheet(html, onMount) {
  var wrap = document.getElementById('sheetWrap');
  var sheet = document.getElementById('sheet');
  sheet.innerHTML = html;
  wrap.classList.remove('hidden');
  sheet.querySelectorAll('[data-close]').forEach(function (b) {
    b.addEventListener('click', closeSheet);
  });
  if (onMount) onMount(sheet);
}
function closeSheet() {
  document.getElementById('sheetWrap').classList.add('hidden');
  document.getElementById('sheet').innerHTML = '';
}
function confirmSheet(title, text, okLabel, onOk, danger) {
  openSheet(
    '<h3>' + esc(title) + '<button class="close" data-close="1"><svg viewBox="0 0 24 24"><use href="#ic-x"></use></svg></button></h3>' +
    '<p class="small muted" style="margin:0 0 6px">' + esc(text) + '</p>' +
    '<div class="actions"><button class="btn ghost" data-close="1">إلغاء</button>' +
    '<button class="btn ' + (danger ? 'bad' : '') + '" id="okBtn">' + esc(okLabel) + '</button></div>',
    function (s) {
      s.querySelector('#okBtn').addEventListener('click', function () { closeSheet(); onOk(); });
    });
}

/* ---------- router ---------- */
function go(hash) {
  if (location.hash === hash) render(); else location.hash = hash;
}
function parseRoute() {
  var h = (location.hash || '').replace(/^#\/?/, '');
  var parts = h.split('/').filter(Boolean);
  if (!parts.length) return { name: 'cal' };
  if (parts[0] === 'p' && parts[1]) return { name: 'patient', id: parts[1], tab: parts[2] || 'info' };
  if (parts[0] === 'send') return { name: 'send', arg: parts[1] };
  if (['cal', 'patients', 'money', 'more', 'appts'].indexOf(parts[0]) >= 0) return { name: parts[0], arg: parts[1] };
  return { name: 'cal' };
}
function render() {
  var r = parseRoute();
  ST.route = r;
  var main = document.getElementById('main');
  var tab = r.name === 'patient' ? 'patients' : (r.name === 'appts' ? 'cal' : (r.name === 'send' ? 'more' : r.name));
  document.querySelectorAll('.tab').forEach(function (b) {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  if (r.name === 'cal' || r.name === 'appts') main.innerHTML = viewCal();
  else if (r.name === 'patients') main.innerHTML = viewPatients();
  else if (r.name === 'patient') main.innerHTML = viewPatient(r.id, r.tab);
  else if (r.name === 'money') main.innerHTML = viewMoney();
  else if (r.name === 'more') main.innerHTML = viewMore();
  else if (r.name === 'send') main.innerHTML = viewSend();
  bindView(r);
  paintSync();
  window.scrollTo(0, 0);
}

/* ---------- calendar view ---------- */
function apptsOf(dateStr) {
  return all('appts').filter(function (a) { return a.date === dateStr; })
    .sort(function (a, b) { return (a.time || '') < (b.time || '') ? -1 : 1; });
}
function monthGrid(y, m) {
  var first = new Date(y, m, 1);
  var start = new Date(y, m, 1 - first.getDay());
  var cells = [];
  for (var i = 0; i < 42; i++) {
    var d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    cells.push(d);
  }
  return cells;
}
function viewCal() {
  if (!ST.cal) { var n = new Date(); ST.cal = { y: n.getFullYear(), m: n.getMonth() }; }
  var sel = ST.filter.day || todayStr();
  var y = ST.cal.y, m = ST.cal.m;
  var cells = monthGrid(y, m);
  var counts = {};
  all('appts').forEach(function (a) {
    if (!a.date || a.status === 'cancelled') return;
    counts[a.date] = (counts[a.date] || 0) + 1;
  });
  var t = todayStr();
  var grid = cells.map(function (d) {
    var ds = ymd(d);
    var cls = 'cal-day';
    if (d.getMonth() !== m) cls += ' out';
    if (ds === t) cls += ' today';
    if (ds === sel) cls += ' sel';
    var c = counts[ds] || 0;
    var dots = '';
    for (var i = 0; i < Math.min(c, 3); i++) dots += '<i></i>';
    return '<button class="' + cls + '" data-day="' + ds + '"><span>' + d.getDate() + '</span><span class="dots">' + dots + '</span></button>';
  }).join('');

  var list = apptsOf(sel);
  var cards = list.length ? list.map(apptCard).join('') :
    '<div class="empty"><b>مفيش مواعيد</b>اضغط "حجز موعد" تحتها عشان تضيف موعد في ' + fmtDateShort(sel) + '</div>';

  var upcoming = all('appts').filter(function (a) {
    return a.date > t && a.status !== 'cancelled' && a.date <= ymd(new Date(Date.now() + 7 * 864e5));
  }).sort(function (a, b) { return (a.date + a.time) < (b.date + b.time) ? -1 : 1; }).slice(0, 5);

  return '' +
    '<div class="cal">' +
      '<div class="cal-head">' +
        '<div class="m">' + AR_MONTHS[m] + ' ' + y + '</div>' +
        '<div class="cal-nav">' +
          '<button data-mv="prev" aria-label="السابق"><svg viewBox="0 0 24 24" style="transform:rotate(180deg)"><use href="#ic-back"></use></svg></button>' +
          '<button data-mv="today" aria-label="النهاردة" style="width:auto;padding:0 10px;font-size:11.5px;font-weight:800;color:#0A6CF1">النهاردة</button>' +
          '<button data-mv="next" aria-label="التالي"><svg viewBox="0 0 24 24"><use href="#ic-back"></use></svg></button>' +
        '</div>' +
      '</div>' +
      '<div class="cal-grid">' +
        AR_DAYS_SHORT.map(function (l) { return '<div class="cal-dow">' + l + '</div>'; }).join('') +
        grid +
      '</div>' +
    '</div>' +
    '<h2 class="sec">' + dayName(sel) + ' ' + fmtDateShort(sel) +
      '<span class="link" id="bookBtn">+ حجز موعد</span></h2>' +
    cards +
    (upcoming.length ? '<h2 class="sec">المواعيد الجاية</h2>' + upcoming.map(function (a) {
      return '<button class="row" data-open-appt="' + a.id + '">' +
        '<span class="avatar">' + esc((patientName(a.patientId) || '؟').trim().charAt(0)) + '</span>' +
        '<span class="grow"><span class="t">' + esc(patientName(a.patientId)) + '</span>' +
        '<span class="s">' + esc(a.service || 'كشف') + ' · ' + dayName(a.date) + ' ' + fmtDateShort(a.date) + '</span></span>' +
        '<span class="end"><span class="badge">' + fmtTime(a.time) + '</span></span></button>';
    }).join('') + '<div style="height:10px"></div>' : '') +
    '<div style="height:20px"></div>';
}
function statusTag(s) {
  if (s === 'attended') return '<span class="tag ok">حضر</span>';
  if (s === 'cancelled') return '<span class="tag cancel">ملغي</span>';
  return '<span class="tag wait">مؤكد</span>';
}
function apptCard(a) {
  var st = a.status === 'attended' ? 'attended' : (a.status === 'cancelled' ? 'cancelled' : '');
  return '<div class="appt ' + st + '">' +
    '<div class="bar"></div>' +
    '<div class="body">' +
      '<div class="top">' +
        '<div style="min-width:0"><div class="t">' + esc(patientName(a.patientId)) + '</div>' +
        '<div class="meta">' + esc(a.service || 'كشف') + (a.note ? ' · ' + esc(a.note) : '') + '</div></div>' +
        '<div style="text-align:left"><div class="time">' + fmtTime(a.time) + '</div>' +
        '<div style="margin-top:4px">' + statusTag(a.status) + '</div></div>' +
      '</div>' +
      '<div class="acts">' +
        (a.status !== 'attended' ? '<button class="icon-btn ok" data-appt="' + a.id + '" data-act="attended" title="حضر"><svg viewBox="0 0 24 24"><use href="#ic-check"></use></svg></button>' : '') +
        (a.status !== 'cancelled' ? '<button class="icon-btn bad" data-appt="' + a.id + '" data-act="cancelled" title="ملغي"><svg viewBox="0 0 24 24"><use href="#ic-x"></use></svg></button>' : '') +
        '<button class="icon-btn wa" data-appt="' + a.id + '" data-act="wa" title="تذكير واتساب"><svg viewBox="0 0 24 24"><use href="#ic-wa"></use></svg></button>' +
        '<button class="icon-btn" data-appt="' + a.id + '" data-act="pay" title="تحصيل"><svg viewBox="0 0 24 24"><use href="#ic-cash"></use></svg></button>' +
        '<button class="icon-btn" data-open-appt="' + a.id + '" title="تفاصيل"><svg viewBox="0 0 24 24"><use href="#ic-more"></use></svg></button>' +
      '</div>' +
    '</div>' +
  '</div>';
}

/* ---------- patients list ---------- */
function balanceOf(pid) {
  var charged = all('visits').filter(function (v) { return v.patientId === pid; })
    .reduce(function (s, v) { return s + Number(v.amount || 0); }, 0);
  var paid = all('payments').filter(function (p) { return p.patientId === pid; })
    .reduce(function (s, p) { return s + Number(p.amount || 0); }, 0);
  return { charged: charged, paid: paid, due: charged - paid };
}
function viewPatients() {
  var q = (ST.filter.q || '').trim().toLowerCase();
  var list = all('patients').filter(function (p) {
    if (!q) return true;
    return (p.name || '').toLowerCase().indexOf(q) >= 0 || String(p.phone || '').indexOf(q) >= 0;
  }).sort(function (a, b) { return (a.name || '') < (b.name || '') ? -1 : 1; });
  var rows = list.map(function (p) {
    var b = balanceOf(p.id);
    return '<button class="row" data-patient="' + p.id + '">' +
      '<span class="avatar">' + esc((p.name || '؟').trim().charAt(0)) + '</span>' +
      '<span class="grow"><span class="t">' + esc(p.name) + '</span>' +
      '<span class="s">' + (p.phone ? esc(p.phone) : 'مفيش رقم') + (p.age ? ' · ' + esc(p.age) + ' سنة' : '') + '</span></span>' +
      '<span class="end">' + (b.due > 0 ? '<span class="tag money">عليه ' + money(b.due) + '</span>' : '<span class="tag done">مسدد</span>') + '</span>' +
    '</button>';
  }).join('');
  return '' +
    '<div class="search"><svg viewBox="0 0 24 24"><use href="#ic-people"></use></svg>' +
    '<input id="pq" placeholder="دور على مريض بالاسم أو الرقم" value="' + esc(ST.filter.q || '') + '"></div>' +
    '<div class="btn-row" style="margin-bottom:10px"><button class="btn wide" id="addPatientBtn">+ مريض جديد</button></div>' +
    '<div class="small muted" style="margin:0 4px 8px">' + list.length + ' مريض</div>' +
    (list.length ? '<div class="list">' + rows + '</div>' : '<div class="empty"><b>مفيش مرضى</b>اضغط + عشان تضيف أول مريض</div>') +
    '<div style="height:16px"></div>';
}

/* ---------- patient page ---------- */
function viewPatient(id, tab) {
  var p = get('patients', id);
  if (!p) return '<div class="empty"><b>المريض مش موجود</b>يمكن يكون اتحذف من جهاز تاني</div>';
  var b = balanceOf(id);
  var tabs = [
    ['info', 'بيانات'], ['contact', 'تواصل'], ['medical', 'تاريخ طبي'],
    ['visits', 'الزيارات'], ['money', 'الحساب'], ['xray', 'الأشعة']
  ];
  var body = '';
  if (tab === 'info') {
    body = '<div class="card">' +
      field('pName', 'الاسم', p.name, 'text') +
      '<div class="grid2">' + field('pAge', 'السن', p.age, 'number') + field('pGender', 'النوع', p.gender, 'select', [['', '—'], ['male', 'ذكر'], ['female', 'أنثى']]) + '</div>' +
      field('pAddr', 'العنوان', p.address, 'text') +
      field('pNotes', 'ملاحظات عن المريض', p.notes, 'textarea') +
      '<button class="btn wide" id="saveInfo">حفظ البيانات</button></div>';
  } else if (tab === 'contact') {
    body = '<div class="card">' +
      field('pPhone', 'رقم الموبايل', p.phone, 'tel') +
      field('pPhone2', 'رقم تاني', p.phone2, 'tel') +
      '<div class="btn-row"><a class="btn ghost" style="flex:1" href="tel:' + esc(p.phone || '') + '">اتصال</a>' +
      '<a class="btn ghost" style="flex:1" target="_blank" href="' + waLink(p.phone, '') + '">واتساب</a></div>' +
      '<div style="height:10px"></div><button class="btn wide" id="saveContact">حفظ</button></div>';
  } else if (tab === 'medical') {
    body = '<div class="card">' +
      field('pMed', 'التاريخ المرضي / أمراض مزمنة', p.medical, 'textarea') +
      field('pAllergy', 'حساسية', p.allergy, 'textarea') +
      field('pMeds', 'أدوية بياخدها', p.meds, 'textarea') +
      '<button class="btn wide" id="saveMedical">حفظ</button></div>';
  } else if (tab === 'visits') {
    var vs = all('visits').filter(function (v) { return v.patientId === id; })
      .sort(function (a, b2) { return (a.date || '') < (b2.date || '') ? 1 : -1; });
    body = (vs.length ? '<div class="list">' + vs.map(function (v) {
      var paid = all('payments').filter(function (x) { return x.visitId === v.id; })
        .reduce(function (s, x) { return s + Number(x.amount || 0); }, 0);
      var left = Number(v.amount || 0) - paid;
      return '<div class="row"><span class="avatar g"><svg viewBox="0 0 100 100" style="width:20px;height:20px"><use href="#ic-tooth"></use></svg></span>' +
        '<span class="grow"><span class="t">' + esc(v.service || 'زيارة') + (v.tooth ? ' · سن ' + esc(v.tooth) : '') + '</span>' +
        '<span class="s">' + fmtDate(v.date) + (v.notes ? ' · ' + esc(v.notes) : '') + '</span></span>' +
        '<span class="end">' + (v.amount ? '<b>' + money(v.amount) + '</b>' : '') +
        (left > 0 ? '<span class="tag money">متبقي ' + money(left) + '</span>' : (v.amount ? '<span class="tag ok">مسدد</span>' : '')) + '</span></div>';
    }).join('') + '</div>' : '<div class="empty"><b>مفيش زيارات</b>سجل أول زيارة للمريض ده</div>') +
      '<div style="height:12px"></div><button class="btn wide" id="addVisit">+ زيارة جديدة</button>';
  } else if (tab === 'xray') {
    var xs = all('xrays').filter(function (x) { return x.patientId === id; })
      .sort(function (a, b2) { return (a.date || '') < (b2.date || '') ? 1 : -1; });
    body = (xs.length ? '<div class="xgrid">' + xs.map(function (x) {
      return '<button class="xcell" data-xray="' + x.id + '"><img data-drive="' + esc(x.driveId) + '" alt="أشعة"><span class="xdate">' + fmtDateShort(x.date) + '</span></button>';
    }).join('') + '</div>' : '<div class="empty"><b>مفيش أشعة</b>ضيف صورة الأشعة بتاعة المريض ده</div>') +
      '<div style="height:12px"></div><button class="btn wide" id="addXray">+ إضافة صورة أشعة</button>' +
      '<p class="small muted" style="margin-top:10px;text-align:center">الصور بتتخزن في درايف بتاعك ومحدش يشوفها غير من التطبيق.</p>';
  } else if (tab === 'money') {
    var ps = all('payments').filter(function (x) { return x.patientId === id; })
      .sort(function (a, b2) { return (a.date || '') < (b2.date || '') ? 1 : -1; });
    body = '<div class="stat-grid" style="margin-bottom:12px">' +
      '<div class="stat"><div class="k">إجمالي المستحق</div><div class="v">' + money(b.charged) + '</div></div>' +
      '<div class="stat"><div class="k">المدفوع</div><div class="v pos">' + money(b.paid) + '</div></div>' +
      '</div>' +
      '<div class="card" style="display:flex;align-items:center;justify-content:space-between">' +
      '<div><div class="small muted">الباقي على المريض</div><div class="bignum ' + (b.due > 0 ? 'neg' : 'pos') + '">' + money(b.due) + '</div></div>' +
      '<button class="btn sm" id="addPayment">+ دفعة</button></div>' +
      (ps.length ? '<h2 class="sec">الدفعات</h2><div class="list">' + ps.map(function (x) {
        return '<div class="row"><span class="grow"><span class="t">' + money(x.amount) + '</span>' +
          '<span class="s">' + fmtDate(x.date) + (x.note ? ' · ' + esc(x.note) : '') + '</span></span>' +
          '<span class="end"><span class="tag ok">مدفوع</span></span></div>';
      }).join('') + '</div>' : '');
  }

  return '<a class="back-link" href="#/patients"><svg viewBox="0 0 24 24" style="transform:rotate(180deg)"><use href="#ic-back"></use></svg>كل المرضى</a>' +
    '<div class="p-head"><div class="top"><div class="av">' + esc((p.name || '؟').trim().charAt(0)) + '</div>' +
    '<div style="min-width:0"><h2>' + esc(p.name) + '</h2><div class="sub">' + (p.phone ? esc(p.phone) : 'مفيش رقم') +
    (p.age ? ' · ' + esc(p.age) + ' سنة' : '') + '</div></div></div>' +
    '<div class="quick">' +
    '<a href="tel:' + esc(p.phone || '') + '"><svg viewBox="0 0 24 24"><use href="#ic-phone"></use></svg>اتصال</a>' +
    '<a target="_blank" href="' + waLink(p.phone, '') + '"><svg viewBox="0 0 24 24"><use href="#ic-wa"></use></svg>واتساب</a>' +
    '<button id="pBook"><svg viewBox="0 0 24 24"><use href="#ic-cal"></use></svg>حجز</button>' +
    '</div></div>' +
    '<div class="chips wrap" style="margin-bottom:12px">' + tabs.map(function (t) {
      return '<a class="chip ' + (t[0] === tab ? 'on' : '') + '" style="text-decoration:none" href="#/p/' + id + '/' + t[0] + '">' + t[1] + '</a>';
    }).join('') + '</div>' + body +
    '<div style="height:14px"></div>' +
    '<button class="btn ghost wide" id="delPatient" style="color:#DE3F35;border-color:#f6cdc9">حذف المريض</button>';
}
function field(id, label, val, type, opts) {
  var input;
  if (type === 'textarea') input = '<textarea id="' + id + '">' + esc(val || '') + '</textarea>';
  else if (type === 'select') {
    input = '<select id="' + id + '">' + (opts || []).map(function (o) {
      return '<option value="' + esc(o[0]) + '"' + (String(val || '') === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
    }).join('') + '</select>';
  } else input = '<input id="' + id + '" type="' + (type || 'text') + '" value="' + esc(val == null ? '' : val) + '"' + (type === 'number' ? ' inputmode="numeric"' : '') + '>';
  return '<div class="field"><label for="' + id + '">' + esc(label) + '</label>' + input + '</div>';
}
function waLink(phone, text) {
  var d = String(phone || '').replace(/[^0-9]/g, '');
  if (d.indexOf('0') === 0) d = '20' + d.slice(1);
  return 'https://wa.me/' + d + '?text=' + encodeURIComponent(text || '');
}
function val(id) { var e = document.getElementById(id); return e ? e.value.trim() : ''; }

/* ---------- x-rays ---------- */
function compressImage(file, maxDim) {
  return new Promise(function (res, rej) {
    var img = new Image();
    var url = URL.createObjectURL(file);
    img.onload = function () {
      var scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * scale));
      c.height = Math.max(1, Math.round(img.height * scale));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      var data = c.toDataURL('image/jpeg', 0.72).split(',')[1];
      URL.revokeObjectURL(url);
      res({ data: data, w: c.width, h: c.height });
    };
    img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('مش قادر أقرا الصورة')); };
    img.src = url;
  });
}
function openXrayUpload(pid) {
  openSheet(
    '<h3>إضافة صورة أشعة<button class="close" data-close="1"><svg viewBox="0 0 24 24"><use href="#ic-x"></use></svg></button></h3>' +
    '<div class="info-box" style="margin-bottom:12px">' + esc(patientName(pid)) + '</div>' +
    '<div class="field"><label>نوع الأشعة / وصف</label><input id="xrTitle" type="text" placeholder="مثال: بانوراما"></div>' +
    field('xrDate', 'التاريخ', todayStr(), 'date') +
    '<div class="field"><label>الصورة</label><input id="xrFile" type="file" accept="image/*"></div>' +
    '<div id="xrPrev" class="small muted"></div>' +
    '<div class="actions"><button class="btn ghost" data-close="1">إلغاء</button><button class="btn" id="xrSave">حفظ الصورة</button></div>',
    function (s) {
      var f = s.querySelector('#xrFile');
      f.addEventListener('change', function () {
        var file = f.files && f.files[0];
        s.querySelector('#xrPrev').textContent = file ? ('اتظبطت: ' + file.name) : '';
      });
      s.querySelector('#xrSave').addEventListener('click', async function () {
        var file = f.files && f.files[0];
        if (!file) { toast('اختار صورة الأول', true); return; }
        var btn = s.querySelector('#xrSave');
        btn.textContent = 'بيرفع...';
        try {
          var img = await compressImage(file, 1500);
          var up = await api({ action: 'upload', data: img.data, mime: 'image/jpeg', name: 'xray-' + Date.now() + '.jpg' });
          if (!up || !up.fileId) throw new Error('الرفع فشل');
          await blobSet(up.fileId, 'data:image/jpeg;base64,' + img.data);
          put('xrays', {
            id: uid(), patientId: pid, driveId: up.fileId, date: val('xrDate') || todayStr(),
            title: val('xrTitle'), createdAt: Date.now(), w: img.w, h: img.h
          });
          closeSheet(); toast('الصورة اتحفظت'); render();
        } catch (e) {
          btn.textContent = 'حفظ الصورة';
          toast(e.message && e.message.indexOf('الخادم') >= 0 ? 'محتاج نت عشان ترفع الصور' : ('مش عارف أرفع الصورة: ' + (e.message || '')), true);
        }
      });
    });
}
function openXray(id) {
  var x = get('xrays', id);
  if (!x) return;
  openSheet(
    '<h3>' + esc(x.title || 'أشعة') + '<button class="close" data-close="1"><svg viewBox="0 0 24 24"><use href="#ic-x"></use></svg></button></h3>' +
    '<div class="xfull"><img data-drive="' + esc(x.driveId) + '" alt="أشعة"></div>' +
    '<div class="small muted" style="margin:8px 2px">' + fmtDate(x.date) + ' · ' + esc(patientName(x.patientId)) + '</div>' +
    '<div class="actions"><button class="btn bad" id="delXray">حذف الصورة</button></div>',
    function (s) {
      hydrateXrays(s);
      s.querySelector('#delXray').addEventListener('click', function () {
        closeSheet();
        confirmSheet('حذف الصورة', 'هتتشال من التطبيق ومن درايف.', 'احذف', function () {
          drop('xrays', id);
          api({ action: 'delFile', fileId: x.driveId }).catch(function () { });
          toast('الصورة اتحذفت'); render();
        }, true);
      });
    });
}
async function hydrateXrays(scope) {
  var root = scope || document;
  var imgs = Array.prototype.slice.call(root.querySelectorAll('img[data-drive]'));
  for (var i = 0; i < imgs.length; i++) {
    var img = imgs[i];
    if (img.dataset.done) continue;
    img.dataset.done = '1';
    var id = img.dataset.drive;
    var cached = await blobGet(id);
    if (cached) { img.src = cached; continue; }
    try {
      var j = await api({ action: 'image', fileId: id });
      if (j && j.data) {
        var url = 'data:' + (j.mime || 'image/jpeg') + ';base64,' + j.data;
        await blobSet(id, url);
        img.src = url;
      } else throw new Error('no data');
    } catch (e) {
      var cell = img.parentNode;
      img.remove();
      if (cell) {
        var ph = document.createElement('div');
        ph.className = 'xmiss';
        ph.innerHTML = '<span>الصورة مش متاحة دلوقتي</span><span class="small">هتظهر لما النت يرجع</span>';
        cell.appendChild(ph);
      }
    }
  }
}

/* ---------- money view ---------- */
function rangeBounds(kind) {
  var n = new Date(), from, to = todayStr();
  if (kind === 'today') from = to;
  else if (kind === 'week') { var d = new Date(n); d.setDate(d.getDate() - 6); from = ymd(d); }
  else if (kind === 'month') from = n.getFullYear() + '-' + pad(n.getMonth() + 1) + '-01';
  else return { from: '0000-01-01', to: '9999-12-31' };
  return { from: from, to: to };
}
function viewMoney() {
  var kind = ST.filter.range || 'month';
  var r = rangeBounds(kind);
  var pays = all('payments').filter(function (p) { return p.date >= r.from && p.date <= r.to; });
  var exps = all('expenses').filter(function (e) { return e.date >= r.from && e.date <= r.to; });
  var gained = pays.reduce(function (s, p) { return s + Number(p.amount || 0); }, 0);
  var spent = exps.reduce(function (s, e) { return s + Number(e.amount || 0); }, 0);
  var net = gained - spent;
  var fee = Number(settings().fee || 0);
  var feeVal = Math.round(gained * fee / 100);
  var totalDue = all('patients').reduce(function (s, p) { return s + Math.max(0, balanceOf(p.id).due); }, 0);

  var days = [], i;
  for (i = 6; i >= 0; i--) {
    var d = new Date(); d.setDate(d.getDate() - i);
    var ds = ymd(d);
    var v = pays.filter(function (p) { return p.date === ds; }).reduce(function (s, p) { return s + Number(p.amount || 0); }, 0);
    days.push({ ds: ds, v: v, lb: AR_DAYS_SHORT[d.getDay()] });
  }
  var max = Math.max.apply(null, days.map(function (x) { return x.v; }).concat([1]));
  var chart = days.map(function (x) {
    var h = Math.round((x.v / max) * 100);
    return '<div class="bar"><div class="fill" style="height:' + Math.max(h, 2) + '%"></div><div class="lb">' + x.lb + '</div></div>';
  }).join('');

  var tx = pays.map(function (p) { return { d: p.date, t: 'in', title: patientName(p.patientId), sub: p.note || 'دفعة', amount: Number(p.amount || 0) }; })
    .concat(exps.map(function (e) { return { d: e.date, t: 'out', title: e.title, sub: 'مصروف', amount: Number(e.amount || 0) }; }))
    .sort(function (a, b) { return (a.d || '') < (b.d || '') ? 1 : -1; });

  return '' +
    '<div class="chips" style="margin-bottom:12px">' +
      [['today', 'النهاردة'], ['week', '٧ أيام'], ['month', 'الشهر'], ['all', 'الكل']].map(function (k) {
        return '<button class="chip ' + (kind === k[0] ? 'on' : '') + '" data-range="' + k[0] + '">' + k[1] + '</button>';
      }).join('') + '</div>' +
    '<div class="stat-grid">' +
      '<div class="stat blue"><div class="k">المحصّل</div><div class="v">' + money(gained) + '</div></div>' +
      '<div class="stat"><div class="k">المصروفات</div><div class="v">' + money(spent) + '</div></div>' +
    '</div>' +
    '<div class="card" style="margin-top:10px">' +
      '<div class="kv"><span class="k">الصافي</span><span class="v ' + (net >= 0 ? 'pos' : 'neg') + '">' + money(net) + '</span></div>' +
      (fee > 0 ? '<div class="kv"><span class="k">نسبة العيادة (' + fee + '٪)</span><span class="v">' + money(feeVal) + '</span></div>' +
        '<div class="kv"><span class="k">صافي ليك بعد النسبة</span><span class="v">' + money(net - feeVal) + '</span></div>' : '') +
      '<div class="kv"><span class="k">مستحق على المرضى (الكل)</span><span class="v neg">' + money(totalDue) + '</span></div>' +
    '</div>' +
    '<h2 class="sec">تحصيل آخر ٧ أيام</h2>' +
    '<div class="card"><div class="chart">' + chart + '</div></div>' +
    '<h2 class="sec">الحركة</h2>' +
    '<div class="btn-row" style="margin-bottom:10px">' +
      '<button class="btn soft" id="addPay" style="flex:1">+ تحصيل</button>' +
      '<button class="btn ghost" id="addExp" style="flex:1">+ مصروف</button>' +
    '</div>' +
    (tx.length ? '<div class="list">' + tx.map(function (x) {
      return '<div class="row"><span class="avatar ' + (x.t === 'in' ? 'g' : 'p') + '">' + (x.t === 'in' ? '↓' : '↑') + '</span>' +
        '<span class="grow"><span class="t">' + esc(x.title) + '</span><span class="s">' + fmtDate(x.d) + ' · ' + esc(x.sub) + '</span></span>' +
        '<span class="end"><b class="' + (x.t === 'in' ? 'pos' : 'neg') + '">' + money(x.amount) + '</b></span></div>';
    }).join('') + '</div>' : '<div class="empty"><b>مفيش حركة</b>سجل تحصيل أو مصروف</div>');
}

/* ---------- more / settings ---------- */
function viewMore() {
  var s = settings();
  var pend = ST.pending.length;
  return '' +
    '<h2 class="sec">رسالة للمرضى</h2>' +
    '<div class="card"><div style="display:flex;align-items:center;justify-content:space-between;gap:10px">' +
      '<div><div style="font-weight:800">ابعت رسالة واتساب</div><div class="small muted">لكل المرضى، واحد واحد — مع صورة لو عايز</div></div>' +
      '<a class="btn sm" style="text-decoration:none" href="#/send">افتح</a>' +
    '</div></div>' +
    '<div class="card">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px">' +
        '<div><div style="font-weight:800">المزامنة</div>' +
        '<div class="small muted">آخر مزامنة: ' + (ST.lastSync ? timeAgo(ST.lastSync) : 'لسه') + (pend ? ' · ' + pend + ' تعديل منتظر' : '') + '</div></div>' +
        '<button class="btn sm" id="syncNow">زامن دلوقتي</button>' +
      '</div>' +
      (ST.error ? '<div class="warn-box" style="margin-top:10px">مشكلة في المزامنة: ' + esc(ST.error) + '<br>التعديلات محفوظة على الجهاز وهتترفع لوحدها أول ما الاتصال يرجع.</div>' : '') +
    '</div>' +
    '<h2 class="sec">النسخ الاحتياطي</h2>' +
    '<div class="warn-box" style="margin-bottom:10px"><b>مهم:</b> البيانات محفوظة على التليفون وكمان على جوجل شيت العيادة. لو مسحت بيانات كروم أو شلت التطبيق، اعمل نسخة احتياطية الأول عشان تبقى في إيدك.</div>' +
    '<div class="btn-row">' +
      '<button class="btn" id="expBtn" style="flex:1">تنزيل نسخة احتياطية</button>' +
      '<button class="btn ghost" id="impBtn" style="flex:1">استعادة من نسخة</button>' +
    '</div>' +
    '<input type="file" id="impFile" accept="application/json,.json" class="hidden">' +
    '<div style="height:10px"></div>' +
    '<button class="btn soft wide" id="legacyBtn">استيراد من التطبيق القديم</button>' +
    '<input type="file" id="legacyFile" accept="application/json,.json" class="hidden">' +
    '<h2 class="sec">بيانات العيادة</h2>' +
    '<div class="card">' +
      field('sDoctor', 'اسم الدكتور', s.doctor || CFG.doctorName) +
      field('sClinic', 'اسم العيادة', s.clinic || CFG.clinicName) +
      field('sPhone', 'رقم العيادة', s.phone || CFG.phone, 'tel') +
      field('sAddress', 'العنوان', s.address || CFG.address) +
      '<div class="grid2">' + field('sHours', 'مواعيد العمل', s.hours || '٥ – ١١ مساءً') + field('sFee', 'نسبة العيادة ٪', s.fee || 0, 'number') + '</div>' +
      '<button class="btn wide" id="saveSettings">حفظ</button>' +
    '</div>' +
    '<h2 class="sec">الخدمات والأسعار</h2>' +
    '<div class="card" id="servBox">' + servicesEditor(s.services || []) +
      '<button class="btn soft wide" id="addServ" style="margin-top:10px">+ خدمة جديدة</button>' +
      '<button class="btn wide" id="saveServ" style="margin-top:8px">حفظ الأسعار</button>' +
    '</div>' +
    '<h2 class="sec">الأمان</h2>' +
    '<div class="btn-row"><button class="btn ghost" id="changePin" style="flex:1">تغيير الرقم السري</button>' +
    '<button class="btn ghost" id="lockBtn" style="flex:1">قفل التطبيق</button></div>' +
    '<h2 class="sec">عن التطبيق</h2>' +
    '<div class="card small muted" style="line-height:1.7">' +
      'عيادتي — نسخة ' + VERSION + '<br>' +
      'كل بيانات المرضى محفوظة على أجهزة العيادة وفي شيت جوجل الخاص بالعيادة، مفيش أي سيرفر تاني. ' +
      'التطبيق شغال حتى لو النت قطع، وأي تعديل بيتحفظ ويتزامن أول ما يرجع.' +
      '<div class="divider"></div>' +
      'لو التطبيق مش على الشاشة الرئيسية: افتحه من كروم ← قائمة (⋮) ← "إضافة إلى الشاشة الرئيسية".' +
    '</div>';
}
function servicesEditor(list) {
  return (list.length ? list : [{ name: '', price: '' }]).map(function (s, i) {
    return '<div class="serv-row"><input type="text" data-serv="name" data-i="' + i + '" value="' + esc(s.name || '') + '" placeholder="اسم الخدمة">' +
      '<input type="number" data-serv="price" data-i="' + i + '" value="' + esc(s.price == null ? '' : s.price) + '" placeholder="السعر">' +
      '<button class="del" data-del-serv="' + i + '"><svg viewBox="0 0 24 24"><use href="#ic-x"></use></svg></button></div>';
  }).join('');
}

/* ---------- event wiring ---------- */
function bindView(r) {
  var main = document.getElementById('main');

  if (r.name === 'cal' || r.name === 'appts') {
    main.querySelectorAll('[data-day]').forEach(function (b) {
      b.addEventListener('click', function () { ST.filter.day = b.dataset.day; render(); });
    });
    main.querySelectorAll('[data-mv]').forEach(function (b) {
      b.addEventListener('click', function () {
        var mv = b.dataset.mv;
        if (mv === 'today') { var n = new Date(); ST.cal = { y: n.getFullYear(), m: n.getMonth() }; ST.filter.day = todayStr(); }
        else {
          var m = ST.cal.m + (mv === 'next' ? 1 : -1), y = ST.cal.y;
          if (m > 11) { m = 0; y++; } if (m < 0) { m = 11; y--; }
          ST.cal = { y: y, m: m };
        }
        render();
      });
    });
    var book = main.querySelector('#bookBtn'), fab = main.querySelector('#bookFab');
    if (book) book.addEventListener('click', function () { openBooking(null, ST.filter.day || todayStr()); });
    if (fab) fab.addEventListener('click', function () { openBooking(null, ST.filter.day || todayStr()); });
    main.querySelectorAll('[data-act]').forEach(function (b) {
      b.addEventListener('click', function () { apptAction(b.dataset.appt, b.dataset.act); });
    });
    main.querySelectorAll('[data-open-appt]').forEach(function (b) {
      b.addEventListener('click', function () { openAppt(b.dataset.openAppt); });
    });
  }

  if (r.name === 'patients') {
    var q = main.querySelector('#pq');
    if (q) q.addEventListener('input', function () { ST.filter.q = q.value; var pos = q.selectionStart; render(); var nq = document.getElementById('pq'); if (nq) { nq.focus(); nq.setSelectionRange(pos, pos); } });
    var add = main.querySelector('#addPatientBtn') || main.querySelector('#addPatientFab');
    if (add) add.addEventListener('click', function () { openPatientForm(null, function (p) { go('#/p/' + p.id); }); });
    main.querySelectorAll('[data-patient]').forEach(function (b) {
      b.addEventListener('click', function () { go('#/p/' + b.dataset.patient); });
    });
  }

  if (r.name === 'patient') {
    var id = r.id, p = get('patients', id);
    if (!p) return;
    var save = function (patch, msg) {
      put('patients', Object.assign({}, p, patch, { id: id }));
      toast(msg || 'تم الحفظ');
      render();
    };
    var s1 = main.querySelector('#saveInfo');
    if (s1) s1.addEventListener('click', function () {
      if (!val('pName')) { toast('اكتب اسم المريض', true); return; }
      save({ name: val('pName'), age: val('pAge'), gender: val('pGender'), address: val('pAddr'), notes: val('pNotes') }, 'بيانات المريض اتحفظت');
    });
    var s2 = main.querySelector('#saveContact');
    if (s2) s2.addEventListener('click', function () { save({ phone: val('pPhone'), phone2: val('pPhone2') }, 'التواصل اتحفظ'); });
    var s3 = main.querySelector('#saveMedical');
    if (s3) s3.addEventListener('click', function () { save({ medical: val('pMed'), allergy: val('pAllergy'), meds: val('pMeds') }, 'التاريخ الطبي اتحفظ'); });
    var av = main.querySelector('#addVisit');
    if (av) av.addEventListener('click', function () { openVisitForm(id); });
    var ap = main.querySelector('#addPayment');
    if (ap) ap.addEventListener('click', function () { openPaymentForm(id); });
    var pb = main.querySelector('#pBook');
    if (pb) pb.addEventListener('click', function () { openBooking(id, todayStr()); });
    var ax = main.querySelector('#addXray');
    if (ax) ax.addEventListener('click', function () { openXrayUpload(id); });
    main.querySelectorAll('[data-xray]').forEach(function (b) {
      b.addEventListener('click', function () { openXray(b.dataset.xray); });
    });
    hydrateXrays();
    var onChip = main.querySelector('.chip.on');
    if (onChip && onChip.scrollIntoView) onChip.scrollIntoView({ inline: 'center', block: 'nearest' });
    var dp = main.querySelector('#delPatient');
    if (dp) dp.addEventListener('click', function () {
      confirmSheet('حذف المريض', 'هيتحذف المريض من القايمة. الزيارات والدفعات القديمة تفضل في الحسابات.', 'احذف', function () {
        drop('patients', id); toast('المريض اتحذف'); go('#/patients');
      }, true);
    });
  }

  if (r.name === 'money') {
    main.querySelectorAll('[data-range]').forEach(function (b) {
      b.addEventListener('click', function () { ST.filter.range = b.dataset.range; render(); });
    });
    var ap2 = main.querySelector('#addPay');
    if (ap2) ap2.addEventListener('click', function () { openPaymentForm(null); });
    var ae = main.querySelector('#addExp');
    if (ae) ae.addEventListener('click', function () { openExpenseForm(); });
  }

  if (r.name === 'more') {
    var sn = main.querySelector('#syncNow');
    if (sn) sn.addEventListener('click', function () { toast('بيزامن...'); sync(); });
    var ex = main.querySelector('#expBtn');
    if (ex) ex.addEventListener('click', exportBackup);
    var im = main.querySelector('#impBtn');
    if (im) im.addEventListener('click', function () { main.querySelector('#impFile').click(); });
    var fi = main.querySelector('#impFile');
    if (fi) fi.addEventListener('change', function () { importBackup(fi.files[0]); });
    var lb = main.querySelector('#legacyBtn');
    var lf = main.querySelector('#legacyFile');
    if (lb && lf) {
      lb.addEventListener('click', function () { lf.click(); });
      lf.addEventListener('change', function () { importLegacy(lf.files[0]); });
    }
    var ss = main.querySelector('#saveSettings');
    if (ss) ss.addEventListener('click', function () {
      saveSettings({ doctor: val('sDoctor'), clinic: val('sClinic'), phone: val('sPhone'), address: val('sAddress'), hours: val('sHours'), fee: Number(val('sFee') || 0) });
      toast('بيانات العيادة اتحفظت'); render();
    });
    var as = main.querySelector('#addServ');
    if (as) as.addEventListener('click', function () {
      var s = readServices(); s.push({ name: '', price: '' });
      saveSettings({ services: s }); render();
    });
    var sv = main.querySelector('#saveServ');
    if (sv) sv.addEventListener('click', function () {
      var s = readServices().filter(function (x) { return x.name; });
      saveSettings({ services: s }); toast('الخدمات والأسعار اتحفظت'); render();
    });
    main.querySelectorAll('[data-del-serv]').forEach(function (b) {
      b.addEventListener('click', function () {
        var s = readServices(); s.splice(+b.dataset.delServ, 1);
        saveSettings({ services: s }); render();
      });
    });
    var cp = main.querySelector('#changePin');
    if (cp) cp.addEventListener('click', openChangePin);
    var lk = main.querySelector('#lockBtn');
    if (lk) lk.addEventListener('click', function () { lockNow(); });
  }

  if (r.name === 'send') bindSend(main);
}
function readServices() {
  var box = document.getElementById('servBox');
  if (!box) return settings().services || [];
  var names = box.querySelectorAll('[data-serv="name"]');
  var prices = box.querySelectorAll('[data-serv="price"]');
  var out = [];
  for (var i = 0; i < names.length; i++) {
    out.push({ name: names[i].value.trim(), price: Number(prices[i].value || 0) });
  }
  return out;
}
function serviceOptions(sel) {
  var list = settings().services || [];
  var o = '<option value="">— اختر الخدمة —</option>';
  list.forEach(function (s) {
    o += '<option value="' + esc(s.name) + '" data-price="' + (s.price || 0) + '"' + (sel === s.name ? ' selected' : '') + '>' +
      esc(s.name) + (s.price ? ' — ' + num(s.price) : '') + '</option>';
  });
  o += '<option value="__other"' + (sel === '__other' ? ' selected' : '') + '>خدمة تانية (اكتبها)</option>';
  return o;
}
function patientOptions(sel) {
  var list = all('patients').sort(function (a, b) { return (a.name || '') < (b.name || '') ? -1 : 1; });
  return '<option value="">— اختر المريض —</option>' + list.map(function (p) {
    return '<option value="' + p.id + '"' + (sel === p.id ? ' selected' : '') + '>' + esc(p.name) + (p.phone ? ' — ' + esc(p.phone) : '') + '</option>';
  }).join('');
}

/* ---------- appointment actions ---------- */
function apptAction(id, act) {
  var a = get('appts', id);
  if (!a) return;
  if (act === 'attended' || act === 'cancelled' || act === 'confirmed') {
    put('appts', Object.assign({}, a, { status: act }));
    toast(act === 'attended' ? 'تم تسجيل الحضور' : (act === 'cancelled' ? 'الموعد اتلغى' : 'الموعد اتأكد'));
    render();
  } else if (act === 'wa') {
    var p = get('patients', a.patientId);
    var msg = 'أهلاً ' + (p ? p.name : '') + '، بنفكرك بموعدك في ' + (settings().clinic || CFG.clinicName) +
      ' يوم ' + dayName(a.date) + ' ' + fmtDate(a.date) + ' الساعة ' + fmtTime(a.time) + '. لو محتاج تغير الموعد كلمنا.';
    window.open(waLink(p && p.phone, msg), '_blank');
  } else if (act === 'pay') {
    openPaymentForm(a.patientId);
  }
}
function openAppt(id) {
  var a = get('appts', id);
  if (!a) return;
  var p = get('patients', a.patientId);
  openSheet(
    '<h3>تفاصيل الموعد<button class="close" data-close="1"><svg viewBox="0 0 24 24"><use href="#ic-x"></use></svg></button></h3>' +
    '<div class="card" style="box-shadow:none;border:1px solid var(--line)">' +
      '<div class="kv"><span class="k">المريض</span><span class="v">' + esc(p ? p.name : '—') + '</span></div>' +
      '<div class="kv"><span class="k">التاريخ</span><span class="v">' + dayName(a.date) + ' ' + fmtDate(a.date) + '</span></div>' +
      '<div class="kv"><span class="k">الساعة</span><span class="v">' + fmtTime(a.time) + '</span></div>' +
      '<div class="kv"><span class="k">الخدمة</span><span class="v">' + esc(a.service || 'كشف') + '</span></div>' +
      '<div class="kv"><span class="k">الحالة</span><span class="v">' + statusTag(a.status) + '</span></div>' +
      (a.note ? '<div class="kv"><span class="k">ملاحظة</span><span class="v">' + esc(a.note) + '</span></div>' : '') +
    '</div>' +
    '<div class="actions"><button class="btn ghost" id="editAppt">تعديل</button>' +
    '<button class="btn bad" id="delAppt">حذف</button></div>',
    function (s) {
      s.querySelector('#editAppt').addEventListener('click', function () { closeSheet(); openBooking(a.patientId, a.date, a); });
      s.querySelector('#delAppt').addEventListener('click', function () {
        closeSheet(); drop('appts', id); toast('الموعد اتحذف'); render();
      });
    });
}

/* ---------- forms ---------- */
function openBooking(patientId, date, editing) {
  var a = editing || { date: date || todayStr(), time: nowTime(), status: 'confirmed', service: '' };
  openSheet(
    '<h3>' + (editing ? 'تعديل موعد' : 'حجز موعد') + '<button class="close" data-close="1"><svg viewBox="0 0 24 24"><use href="#ic-x"></use></svg></button></h3>' +
    (patientId ? '' : '<div class="field"><label>المريض</label><select id="bPatient">' + patientOptions(patientId) + '</select>' +
      '<div class="hint"><a href="#" id="newPatLink" style="color:#0A6CF1;font-weight:700">+ مريض جديد مش في القايمة</a></div></div>') +
    (patientId ? '<div class="info-box" style="margin-bottom:12px">المريض: <b>' + esc(patientName(patientId)) + '</b></div>' : '') +
    '<div class="grid2">' + field('bDate', 'التاريخ', a.date, 'date') + field('bTime', 'الساعة', a.time, 'time') + '</div>' +
    '<div class="field"><label>الخدمة</label><select id="bService">' + serviceOptions(a.service) + '</select></div>' +
    '<div class="field hidden" id="bOtherWrap"><label>اسم الخدمة</label><input id="bOther" type="text"></div>' +
    field('bNote', 'ملاحظة', a.note, 'text') +
    '<div class="actions"><button class="btn ghost" data-close="1">إلغاء</button><button class="btn" id="saveAppt">حفظ الموعد</button></div>',
    function (s) {
      var sel = s.querySelector('#bService');
      var other = s.querySelector('#bOtherWrap');
      function syncOther() { other.classList.toggle('hidden', sel.value !== '__other'); }
      sel.addEventListener('change', syncOther); syncOther();
      var nl = s.querySelector('#newPatLink');
      if (nl) nl.addEventListener('click', function (e) {
        e.preventDefault();
        openPatientForm(null, function (p) { closeSheet(); openBooking(p.id, date, editing); });
      });
      s.querySelector('#saveAppt').addEventListener('click', function () {
        var pid = patientId || (s.querySelector('#bPatient') ? s.querySelector('#bPatient').value : '');
        if (!pid) { toast('اختر المريض الأول', true); return; }
        if (!val('bDate')) { toast('اختار التاريخ', true); return; }
        var svc = sel.value === '__other' ? val('bOther') : sel.value;
        var rec = Object.assign({}, a, {
          id: a.id || uid(), patientId: pid, date: val('bDate'), time: val('bTime') || '17:00',
          service: svc, note: val('bNote'), status: a.status || 'confirmed'
        });
        put('appts', rec);
        closeSheet(); toast(editing ? 'الموعد اتعدل' : 'الموعد اتحجز');
        ST.filter.day = rec.date;
        render();
      });
    });
}
function openPatientForm(p, done) {
  var isNew = !p;
  p = p || {};
  openSheet(
    '<h3>' + (isNew ? 'مريض جديد' : 'تعديل بيانات المريض') + '<button class="close" data-close="1"><svg viewBox="0 0 24 24"><use href="#ic-x"></use></svg></button></h3>' +
    field('nName', 'اسم المريض *', p.name) +
    '<div class="grid2">' + field('nPhone', 'الموبايل', p.phone, 'tel') + field('nAge', 'السن', p.age, 'number') + '</div>' +
    field('nGender', 'النوع', p.gender, 'select', [['', '—'], ['male', 'ذكر'], ['female', 'أنثى']]) +
    '<div class="actions"><button class="btn ghost" data-close="1">إلغاء</button><button class="btn" id="savePat">حفظ</button></div>',
    function (s) {
      s.querySelector('#savePat').addEventListener('click', function () {
        var name = val('nName');
        if (!name) { toast('اكتب اسم المريض', true); return; }
        var rec = Object.assign({}, p, {
          id: p.id || uid(), name: name, phone: val('nPhone'), age: val('nAge'),
          gender: val('nGender'), createdAt: p.createdAt || Date.now()
        });
        put('patients', rec);
        closeSheet(); toast('المريض اتحفظ');
        if (done) done(rec); else render();
      });
    });
}
function openVisitForm(pid) {
  openSheet(
    '<h3>زيارة جديدة<button class="close" data-close="1"><svg viewBox="0 0 24 24"><use href="#ic-x"></use></svg></button></h3>' +
    '<div class="info-box" style="margin-bottom:12px">' + esc(patientName(pid)) + '</div>' +
    '<div class="grid2">' + field('vDate', 'التاريخ', todayStr(), 'date') + field('vTooth', 'رقم السن', '', 'text') + '</div>' +
    '<div class="field"><label>الخدمة</label><select id="vService">' + serviceOptions('') + '</select></div>' +
    '<div class="field hidden" id="vOtherWrap"><label>اسم الخدمة</label><input id="vOther" type="text"></div>' +
    field('vNotes', 'ملاحظات العلاج', '', 'textarea') +
    '<div class="grid2">' + field('vAmount', 'المبلغ المستحق', '', 'number') + field('vPaid', 'دفع كام دلوقتي', '', 'number') + '</div>' +
    '<div class="actions"><button class="btn ghost" data-close="1">إلغاء</button><button class="btn" id="saveVisit">حفظ الزيارة</button></div>',
    function (s) {
      var sel = s.querySelector('#vService'), other = s.querySelector('#vOtherWrap');
      function syncOther() { other.classList.toggle('hidden', sel.value !== '__other'); }
      sel.addEventListener('change', function () {
        syncOther();
        var opt = sel.options[sel.selectedIndex];
        var price = opt && opt.dataset.price;
        if (price && !val('vAmount')) s.querySelector('#vAmount').value = price;
      });
      sel.addEventListener('change', syncOther); syncOther();
      s.querySelector('#saveVisit').addEventListener('click', function () {
        var svc = sel.value === '__other' ? val('vOther') : sel.value;
        var visit = {
          id: uid(), patientId: pid, date: val('vDate') || todayStr(), service: svc,
          tooth: val('vTooth'), notes: val('vNotes'), amount: Number(val('vAmount') || 0), createdAt: Date.now()
        };
        put('visits', visit);
        var paid = Number(val('vPaid') || 0);
        if (paid > 0) {
          put('payments', { id: uid(), patientId: pid, visitId: visit.id, date: visit.date, amount: paid, note: 'مع ' + (svc || 'زيارة') });
        }
        closeSheet(); toast('الزيارة اتسجلت'); render();
      });
    });
}
function openPaymentForm(pid) {
  openSheet(
    '<h3>تسجيل دفعة<button class="close" data-close="1"><svg viewBox="0 0 24 24"><use href="#ic-x"></use></svg></button></h3>' +
    (pid ? '<div class="info-box" style="margin-bottom:12px">' + esc(patientName(pid)) + (balanceOf(pid).due > 0 ? ' — الباقي ' + money(balanceOf(pid).due) : '') + '</div>'
      : '<div class="field"><label>المريض</label><select id="payPatient">' + patientOptions('') + '</select></div>') +
    '<div class="grid2">' + field('payAmount', 'المبلغ', '', 'number') + field('payDate', 'التاريخ', todayStr(), 'date') + '</div>' +
    field('payNote', 'ملاحظة', '', 'text') +
    '<div class="actions"><button class="btn ghost" data-close="1">إلغاء</button><button class="btn" id="savePay">حفظ</button></div>',
    function (s) {
      s.querySelector('#savePay').addEventListener('click', function () {
        var id2 = pid || (s.querySelector('#payPatient') ? s.querySelector('#payPatient').value : '');
        var amt = Number(val('payAmount') || 0);
        if (!id2) { toast('اختر المريض', true); return; }
        if (!amt) { toast('اكتب المبلغ', true); return; }
        put('payments', { id: uid(), patientId: id2, date: val('payDate') || todayStr(), amount: amt, note: val('payNote'), createdAt: Date.now() });
        closeSheet(); toast('الدفعة اتسجلت'); render();
      });
    });
}
function openExpenseForm() {
  openSheet(
    '<h3>مصروف جديد<button class="close" data-close="1"><svg viewBox="0 0 24 24"><use href="#ic-x"></use></svg></button></h3>' +
    field('exTitle', 'البيان', '') +
    '<div class="grid2">' + field('exAmount', 'المبلغ', '', 'number') + field('exDate', 'التاريخ', todayStr(), 'date') + '</div>' +
    '<div class="actions"><button class="btn ghost" data-close="1">إلغاء</button><button class="btn" id="saveExp">حفظ</button></div>',
    function (s) {
      s.querySelector('#saveExp').addEventListener('click', function () {
        if (!val('exTitle')) { toast('اكتب البيان', true); return; }
        put('expenses', { id: uid(), title: val('exTitle'), amount: Number(val('exAmount') || 0), date: val('exDate') || todayStr(), createdAt: Date.now() });
        closeSheet(); toast('المصروف اتسجل'); render();
      });
    });
}

/* ---------- استيراد من التطبيق القديم ---------- */
function toEnglishDigits(str) {
  return String(str == null ? '' : str)
    .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
    .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); });
}
function numOf(v) {
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  var t = toEnglishDigits(v).replace(/[^0-9.\-]/g, '');
  var n = parseFloat(t);
  return isFinite(n) ? n : 0;
}
function dateOf(v) {
  var t = toEnglishDigits(v).trim();
  var m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + pad(+m[2]) + '-' + pad(+m[3]);
  m = t.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
  if (m) {
    var y = +m[3]; if (y < 100) y += 2000;
    return y + '-' + pad(+m[2]) + '-' + pad(+m[1]);
  }
  return todayStr();
}
function timeOf(v) {
  var t = toEnglishDigits(v || '').trim();
  var m = t.match(/^(\d{1,2}):(\d{2})/);
  if (m) return pad(+m[1]) + ':' + m[2];
  return '17:00';
}
function looksLegacy(j) {
  if (!j || typeof j !== 'object') return false;
  var src = (j.data && typeof j.data === 'object') ? j.data : j;
  return Array.isArray(src.patients) || Array.isArray(src.appts) || Array.isArray(src.visits) || Array.isArray(src.files);
}
function legacyMap(raw) {
  var src = raw || {};
  var patients = src.patients || (src.data && src.data.patients) || [];
  var appts = src.appts || (src.data && src.data.appts) || [];
  var visits = src.visits || (src.data && src.data.visits) || [];
  var files = src.files || (src.data && src.data.files) || [];
  var out = { patients: [], appts: [], visits: [], payments: [], files: [], filesCount: files.length, otherFiles: 0, skipped: 0 };
  (files || []).forEach(function (f) {
    if (!f || !f.patientId) { out.skipped++; return; }
    if (/^image\//.test(String(f.type || '')) && typeof f.blob === 'string' && f.blob.indexOf('data:') === 0) {
      out.files.push({ id: 'old-x-' + (f.id || uid()), patientId: 'old-p-' + f.patientId, name: f.name || 'أشعة', date: dateOf(f.date), data: f.blob });
    } else {
      out.otherFiles++;
    }
  });

  patients.forEach(function (p) {
    if (!p) { out.skipped++; return; }
    out.patients.push({
      id: 'old-p-' + (p.id || uid()), name: String(p.name || '').trim() || 'بدون اسم',
      phone: toEnglishDigits(p.phone || '').replace(/[^0-9+]/g, ''),
      age: toEnglishDigits(p.age || ''), gender: '',
      allergy: String(p.allergies || '').trim(),
      notes: String(p.notes || '').trim(),
      createdAt: Date.now()
    });
  });

  appts.forEach(function (a) {
    if (!a || !a.patientId) { out.skipped++; return; }
    var raw = String(a.status || '').trim().toLowerCase();
    var st = (raw === 'done' || raw === 'attended') ? 'attended'
      : (raw === 'cancel' || raw === 'cancelled' || raw === 'canceled') ? 'cancelled'
      : 'confirmed';
    var keep = (raw && st === 'confirmed' && raw !== 'booked' && raw !== 'confirmed') ? ('الحالة القديمة: ' + raw) : '';
    out.appts.push({
      id: 'old-a-' + (a.id || uid()), patientId: 'old-p-' + a.patientId,
      date: dateOf(a.date), time: timeOf(a.time),
      service: String(a.reason || '').trim(), note: keep, status: st
    });
  });

  visits.forEach(function (v) {
    if (!v || !v.patientId) { out.skipped++; return; }
    var amount = numOf(v.cost);
    var paid = numOf(v.paid);
    var service = String(v.treatment || v.diagnosis || '').trim();
    var notes = [v.diagnosis && v.treatment ? String(v.diagnosis).trim() : '', String(v.notes || '').trim()]
      .filter(Boolean).join(' — ');
    var vid = 'old-v-' + (v.id || uid());
    out.visits.push({
      id: vid, patientId: 'old-p-' + v.patientId, date: dateOf(v.date),
      service: service, tooth: String(v.tooth || '').trim(), notes: notes,
      amount: amount, createdAt: Date.now()
    });
    if (paid > 0) {
      out.payments.push({
        id: 'old-m-' + (v.id || uid()), patientId: 'old-p-' + v.patientId, visitId: vid,
        date: dateOf(v.date), amount: paid, note: 'مدفوع من الزيارة القديمة'
      });
    }
  });
  return out;
}
function importLegacy(file) {
  if (!file) return;
  var fr = new FileReader();
  fr.onload = function () {
    var raw;
    try { raw = JSON.parse(fr.result); } catch (e) { toast('الملف مش سليم', true); return; }
    var m;
    try { m = legacyMap(raw); } catch (e) { toast('مش عارف أقرا الملف ده', true); return; }
    if (!m.patients.length && !m.visits.length && !m.appts.length) { toast('مفيش بيانات في الملف ده', true); return; }
    var dueTotal = m.visits.reduce(function (s, v) { return s + (v.amount || 0); }, 0) -
      m.payments.reduce(function (s, p) { return s + (p.amount || 0); }, 0);
    openSheet(
      '<h3>استيراد من التطبيق القديم<button class="close" data-close="1"><svg viewBox="0 0 24 24"><use href="#ic-x"></use></svg></button></h3>' +
      '<div class="card" style="box-shadow:none;border:1px solid var(--line)">' +
        '<div class="kv"><span class="k">المرضى</span><span class="v">' + num(m.patients.length) + '</span></div>' +
        '<div class="kv"><span class="k">المواعيد</span><span class="v">' + num(m.appts.length) + '</span></div>' +
        '<div class="kv"><span class="k">الزيارات</span><span class="v">' + num(m.visits.length) + '</span></div>' +
        '<div class="kv"><span class="k">الدفعات</span><span class="v">' + num(m.payments.length) + '</span></div>' +
        '<div class="kv"><span class="k">إجمالي المستحق</span><span class="v">' + money(Math.max(0, dueTotal)) + '</span></div>' +
        (m.files.length ? '<div class="kv"><span class="k">صور أشعة</span><span class="v">' + num(m.files.length) + ' (هتتنقل)</span></div>' : '') +
        (m.otherFiles ? '<div class="kv"><span class="k">ملفات تانية</span><span class="v muted">' + num(m.otherFiles) + ' (مش بتنتقل)</span></div>' : '') +
        (m.skipped ? '<div class="kv"><span class="k">سجلات مش مكتملة</span><span class="v muted">' + num(m.skipped) + '</span></div>' : '') +
      '</div>' +
      '<p class="small muted" style="margin:10px 2px 0">الاستيراد بيضيف السجلات دي للتطبيق الجديد. لو استوردت نفس الملف تاني مش هتتكرر.</p>' +
      (m.otherFiles ? '<div class="warn-box" style="margin-top:10px">في ' + num(m.otherFiles) + ' ملف مش صورة (زي PDF) مش بيتنقل. الصور بتتنقل.</div>' : '') +
      (m.files.length ? '<p class="small muted" style="margin:8px 2px 0">الصور هتترفع على درايف بتاعك واحد واحد، ممكن تاخد شوية وقت.</p>' : '') +
      '<div class="actions"><button class="btn ghost" data-close="1">إلغاء</button>' +
      '<button class="btn" id="doLegacy">استورد</button></div>',
      function (sheet) {
        sheet.querySelector('#doLegacy').addEventListener('click', async function () {
          var n = 0;
          m.patients.forEach(function (r) { put('patients', r); n++; });
          m.appts.forEach(function (r) { put('appts', r); n++; });
          m.visits.forEach(function (r) { put('visits', r); n++; });
          m.payments.forEach(function (r) { put('payments', r); n++; });
          closeSheet();
          toast('تم استيراد ' + num(n) + ' سجل');
          render();
          scheduleSync(400);
          if (m.files.length) await importLegacyImages(m.files);
        });
      });
  };
  fr.readAsText(file);
}

async function importLegacyImages(list) {
  var ok = 0, failed = 0;
  for (var i = 0; i < list.length; i++) {
    var f = list[i];
    toast('بيرفع الصور… ' + (i + 1) + ' من ' + list.length);
    try {
      var res = await fetch(f.data);
      var blob = await res.blob();
      var file = new File([blob], f.name || 'xray.jpg', { type: blob.type || 'image/jpeg' });
      var img = await compressImage(file, 1500);
      var up = await api({ action: 'upload', data: img.data, mime: 'image/jpeg', name: 'xray-' + Date.now() + '.jpg' });
      if (!up || !up.fileId) throw new Error('upload');
      await blobSet(up.fileId, 'data:image/jpeg;base64,' + img.data);
      put('xrays', {
        id: f.id, patientId: f.patientId, driveId: up.fileId, date: f.date,
        title: String(f.name || '').slice(0, 60), createdAt: Date.now(), w: img.w, h: img.h
      });
      ok++;
    } catch (e) {
      failed++;
    }
  }
  render();
  scheduleSync(400);
  toast(failed ? ('اتنقل ' + ok + ' صورة، و' + failed + ' فشلت — جرب تاني') : ('اتنقلت ' + ok + ' صورة أشعة'), failed > 0);
}

/* ---------- backup ---------- */
function exportBackup() {
  var out = { app: 'عيادتي', version: VERSION, exportedAt: new Date().toISOString(), data: {} };
  TYPES.forEach(function (t) { out.data[t] = all(t); });
  var blob = new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'عيادتي-نسخة-' + todayStr() + '.json';
  document.body.appendChild(a); a.click(); a.remove();
  toast('النسخة اتنزلت على الموبايل');
}
function importBackup(file) {
  if (!file) return;
  var fr = new FileReader();
  fr.onload = function () {
    var j;
    try { j = JSON.parse(fr.result); } catch (e) { toast('الملف مش سليم', true); return; }
    var d = j && j.data;
    if (!d) {
      if (looksLegacy(j)) { importLegacy(file); return; }
      toast('الملف مش نسخة من التطبيق', true); return;
    }
    var counts = TYPES.map(function (t) { return (d[t] || []).length; }).reduce(function (a, b) { return a + b; }, 0);
    if (!counts) {
      if (looksLegacy(j)) { importLegacy(file); return; }
      toast('النسخة فاضية', true); return;
    }
    confirmSheet('استعادة نسخة', 'هيتم دمج ' + counts + ' سجل من النسخة مع البيانات الحالية. السجلات الأحدث هي اللي هتفضل.', 'استعيد', function () {
      TYPES.forEach(function (t) {
        (d[t] || []).forEach(function (rec) {
          if (!rec || !rec.id) return;
          var copy = Object.assign({}, rec);
          delete copy._ts; delete copy._dv;
          put(t, copy);
        });
      });
      toast('تمت الاستعادة');
      render();
      scheduleSync(300);
    });
  };
  fr.readAsText(file);
}

/* ---------- رسالة للمرضى (واتساب) ---------- */
var BC = { text: '', sent: {}, markText: '', img: null, imgName: '', prev: '', prevBlob: null, filter: 'all', ready: false };

function bcDigits(phone) {
  var d = toEnglishDigits(phone).replace(/[^0-9]/g, '');
  if (!d) return '';
  if (d.indexOf('00') === 0) d = d.slice(2);
  if (d.charAt(0) === '0') d = '20' + d.slice(1);
  if (d.length < 11 || d.length > 15) return '';
  return d;
}
function bcWa(num, text) { return 'https://wa.me/' + num + '?text=' + encodeURIComponent(text || ''); }
function bcStore() {
  try {
    localStorage.setItem('clinicapp.send.v1', JSON.stringify({ text: BC.text, sent: BC.sent, markText: BC.markText }));
  } catch (e) { }
}
function bcRestore() {
  try {
    var j = JSON.parse(localStorage.getItem('clinicapp.send.v1') || '{}');
    if (j && typeof j === 'object') {
      BC.text = j.text || '';
      BC.sent = (j.sent && typeof j.sent === 'object') ? j.sent : {};
      BC.markText = j.markText || '';
    }
  } catch (e) { }
  blobGet('send-img').then(function (v) {
    if (v && v.blob) { BC.img = v.blob; BC.imgName = v.name || 'image.jpg'; }
    BC.ready = true;
    if (ST.route && ST.route.name === 'send') bcRepaint();
  }).catch(function () { BC.ready = true; });
}
function bcImgUrl() {
  if (!BC.img) return '';
  if (BC.prev && BC.prevBlob === BC.img) return BC.prev;
  if (BC.prev) { try { URL.revokeObjectURL(BC.prev); } catch (e) { } }
  try { BC.prev = URL.createObjectURL(BC.img); } catch (e) { BC.prev = ''; }
  BC.prevBlob = BC.img;
  return BC.prev;
}
function bcRepaint() {
  if (!ST.route || ST.route.name !== 'send') return;
  var y = window.scrollY || 0;
  render();
  window.scrollTo(0, y);
}
function bcMark(pid, on) {
  if (on) {
    if (!Object.keys(BC.sent).length) BC.markText = BC.text || '';
    BC.sent[pid] = Date.now();
  } else {
    delete BC.sent[pid];
    if (!Object.keys(BC.sent).length) BC.markText = '';
  }
  bcStore();
}
function bcCounts() {
  var ok = 0, sent = 0;
  all('patients').forEach(function (p) {
    if (bcDigits(p.phone)) { ok++; if (BC.sent[p.id]) sent++; }
  });
  return { ok: ok, sent: sent };
}
function bcDownloadImg() {
  if (!BC.img) { toast('مفيش صورة', true); return; }
  var url = bcImgUrl();
  var a = document.createElement('a');
  a.href = url;
  a.download = BC.imgName || ('clinic-msg-' + Date.now() + '.jpg');
  document.body.appendChild(a);
  a.click();
  a.remove();
  toast('الصورة اتحفظت في «التنزيلات» — ارفقها من نفس المحادثة في واتساب');
}
function bcCopy() {
  var t = (BC.text || '').trim();
  if (!t) { toast('مفيش نص تنسخه', true); return; }
  var ok = function () { toast('النص اتنسخ'); };
  var bad = function () {
    var ta = document.createElement('textarea');
    ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); ok(); }
    catch (e) { toast('مش قادر أنسخ — علّم على النص وانسخه بإيدك', true); }
    ta.remove();
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(ok).catch(bad);
  else bad();
}
function bcOpenWa(num, text) {
  var a = document.createElement('a');
  a.href = bcWa(num, text);
  a.target = '_blank';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
function bcCanNative() {
  try { return !!(window.ClinicNative && typeof window.ClinicNative.shareToWhatsApp === 'function'); }
  catch (e) { return false; }
}
function bcNativeShare(pid, num, text) {
  var native, shareToWhatsApp, reader;
  try {
    native = window.ClinicNative;
    shareToWhatsApp = native && native.shareToWhatsApp;
  } catch (e) { return false; }
  if (typeof shareToWhatsApp !== 'function' || !BC.img) return false;
  try { reader = new FileReader(); } catch (e) { return false; }
  var failed = function () {
    toast('ماقدرتش أفتح واتساب بالصورة. استخدم «نص بس» واحفظ الصورة من الزرار فوق.', true);
  };
  reader.onload = function () {
    var dataUrl = String(reader.result || '');
    var comma = dataUrl.indexOf(',');
    var imageBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : '';
    if (!imageBase64) { failed(); return; }
    try {
      var result = shareToWhatsApp.call(native, num, text, imageBase64);
      if (result && typeof result.then === 'function') {
        result.then(function () { bcMark(pid, true); bcRepaint(); }, failed);
      } else if (result === false) {
        failed();
      } else {
        bcMark(pid, true);
        bcRepaint();
      }
    } catch (e) { failed(); }
  };
  reader.onerror = failed;
  try { reader.readAsDataURL(BC.img); }
  catch (e) { return false; }
  return true;
}
function viewSend() {
  var pts = all('patients').sort(function (a, b) { return (a.name || '') < (b.name || '') ? -1 : 1; });
  var c = bcCounts();
  var hasImg = !!BC.img;
  var hasNative = bcCanNative();
  var text = BC.text || '';
  var staleMarks = Object.keys(BC.sent).length && BC.markText !== text;
  var rows = pts.filter(function (p) {
    if (BC.filter === 'left') return bcDigits(p.phone) && !BC.sent[p.id];
    if (BC.filter === 'done') return bcDigits(p.phone) && !!BC.sent[p.id];
    return true;
  }).map(function (p) {
    var num = bcDigits(p.phone);
    var sent = !!BC.sent[p.id];
    var act;
    if (!p.phone) act = '<span class="tag cancel">مفيش رقم</span>';
    else if (!num) act = '<span class="tag cancel">الرقم مش واضح</span>';
    else if (hasImg && hasNative) {
      act = '<button class="btn sm ok" data-bc-native="' + p.id + '">صورة + واتساب</button>';
    } else if (hasImg) {
      act = '<span class="bc-actions"><a class="btn sm ok" style="text-decoration:none" href="' + bcWa(num, text) + '" target="_blank" rel="noopener" data-bc-text="' + p.id + '" data-bc-num="' + num + '">واتساب</a><button class="btn sm ghost" data-bc-save="' + p.id + '">احفظ الصورة</button></span>';
    } else {
      act = '<a class="btn sm ok" style="text-decoration:none" href="' + bcWa(num, text) + '" target="_blank" rel="noopener" data-bc-text="' + p.id + '" data-bc-num="' + num + '">واتساب</a>';
    }
    return '<div class="bc-row' + (sent ? ' bc-sent' : '') + '" data-bc-row="' + p.id + '">' +
      '<span class="avatar' + (sent ? ' g' : '') + '">' + esc((p.name || '؟').trim().charAt(0)) + '</span>' +
      '<span class="grow"><span class="t">' + esc(p.name) + '</span>' +
      '<span class="s">' + (num ? '<span dir="ltr">+' + num + '</span>' : (p.phone ? esc(p.phone) : 'مفيش رقم')) + '</span></span>' +
      '<span class="end"><span class="bc-line">' +
        (!num ? '' : (sent ? '<button class="tag ok" data-bc-undo="' + p.id + '">✓ اتبعت</button>' : '<span class="tag done">لسه</span>')) +
        (num && hasImg && hasNative ? '<a class="bc-mini" href="' + bcWa(num, text) + '" target="_blank" rel="noopener" data-bc-text="' + p.id + '" data-bc-num="' + num + '">نص بس</a>' : '') +
      '</span>' + act + '</span></div>';
  }).join('');

  return '' +
    '<a class="back-link" href="#/more"><svg viewBox="0 0 24 24" style="transform:rotate(180deg)"><use href="#ic-back"></use></svg>المزيد</a>' +
    '<h2 class="sec" style="margin-top:0">رسالة للمرضى</h2>' +
    '<div class="info-box" style="margin-bottom:10px">بتتبعت لواحد واحد: كل مريض ليه زرار بيفتح واتساب برقمه والرسالة مكتوبة جوه، وانت بتدوس إرسال في واتساب. مجاني ومش محتاج أي حاجة زيادة.</div>' +
    '<div class="card">' +
      '<div class="field"><label for="bcText">نص الرسالة</label><textarea id="bcText" placeholder="اكتب الرسالة اللي عايز تبعتها للمرضى">' + esc(text) + '</textarea></div>' +
      '<div class="btn-row">' +
        '<button class="btn soft" id="bcImgBtn">' + (hasImg ? 'تغيير الصورة' : '+ صورة') + '</button>' +
        '<button class="btn ghost" id="bcCopy">انسخ النص</button>' +
        '<button class="btn ghost" id="bcNew">رسالة جديدة</button>' +
      '</div>' +
      '<input type="file" id="bcFile" accept="image/*" class="hidden">' +
      (hasImg ? '<div class="bc-prev"><img src="' + bcImgUrl() + '" alt="صورة الرسالة"><div class="grow"><span class="nm">' + esc(BC.imgName || 'صورة') + '</span><span class="small muted">الصورة المختارة</span></div></div>' +
        '<div class="btn-row" style="margin-top:8px"><button class="btn ghost sm" id="bcImgSave">احفظ الصورة</button><button class="btn ghost sm" id="bcImgDel">شيل الصورة</button></div>' : '') +
    '</div>' +
    (hasImg
      ? (hasNative
        ? '<div class="info-box" style="margin-top:10px">في التطبيق، زر «صورة + واتساب» بيفتح محادثة المريض بالصورة والنص. لو احتجت، استخدم «نص بس» واحفظ الصورة من الزرار فوق.</div>'
        : '<div class="info-box" style="margin-top:10px">من الموقع: دوس «واتساب» عشان تفتح محادثة المريض والنص مكتوب. بعد كده دوس «احفظ الصورة» وارفقها من «التنزيلات» في نفس الشات.</div>')
      : '<div class="info-box" style="margin-top:10px">من غير صورة: الزرار بيفتح محادثة المريض على واتساب والرسالة مكتوبة جوه — انت بتدوس إرسال بس.</div>') +
    (staleMarks ? '<div class="warn-box" style="margin-top:10px">العلامات ✓ اللي تحت متسجلة على نص مختلف عن اللي مكتوب دلوقتي. لو دي رسالة جديدة دوس «رسالة جديدة» وتبدأ من الأول.</div>' : '') +
    '<h2 class="sec">المرضى<span class="link">اتبعت لـ ' + c.sent + ' من ' + c.ok + '</span></h2>' +
    '<div class="chips" style="margin-bottom:8px">' +
      [['all', 'الكل'], ['left', 'لسه'], ['done', 'اتبعت']].map(function (k) {
        return '<button class="chip ' + (BC.filter === k[0] ? 'on' : '') + '" data-bc-filter="' + k[0] + '">' + k[1] + '</button>';
      }).join('') + '</div>' +
    '<div class="small muted" style="margin:0 4px 8px">العلامة ✓ بتتحط أول ما تفتح واتساب — دوس عليها تشيلها لو مش بعت.</div>' +
    (rows ? '<div class="list">' + rows + '</div>'
      : '<div class="empty"><b>مفيش حد هنا</b>' + (pts.length ? 'غيّر الفلتر فوق' : 'ضيف مرضى الأول من «المرضى»') + '</div>') +
    '<div style="height:16px"></div>';
}
function bindSend(main) {
  var ta = main.querySelector('#bcText');
  if (ta) ta.addEventListener('input', function () {
    BC.text = ta.value;
    bcStore();
    main.querySelectorAll('[data-bc-text]').forEach(function (a) {
      a.setAttribute('href', bcWa(a.dataset.bcNum || '', ta.value));
    });
  });
  var ib = main.querySelector('#bcImgBtn');
  var fi = main.querySelector('#bcFile');
  if (ib && fi) {
    ib.addEventListener('click', function () { fi.click(); });
    fi.addEventListener('change', function () {
      var f = fi.files && fi.files[0];
      if (!f) return;
      if (!/^image\//.test(f.type || '')) { toast('اختار صورة بس', true); return; }
      BC.img = f;
      BC.imgName = f.name || 'image.jpg';
      blobSet('send-img', { blob: f, name: BC.imgName });
      bcRepaint();
    });
  }
  var del = main.querySelector('#bcImgDel');
  if (del) del.addEventListener('click', function () {
    BC.img = null; BC.imgName = '';
    blobSet('send-img', null);
    bcRepaint();
  });
  var sv = main.querySelector('#bcImgSave');
  if (sv) sv.addEventListener('click', bcDownloadImg);
  var cp = main.querySelector('#bcCopy');
  if (cp) cp.addEventListener('click', bcCopy);
  var nw = main.querySelector('#bcNew');
  if (nw) nw.addEventListener('click', function () {
    confirmSheet('رسالة جديدة', 'هتتشال علامات الإرسال والرسالة والصورة، وتبدأ رسالة جديدة من الأول.', 'ابدأ من جديد', function () {
      BC.text = ''; BC.sent = {}; BC.markText = ''; BC.img = null; BC.imgName = '';
      blobSet('send-img', null);
      bcStore();
      toast('تمام — ابدأ الرسالة الجديدة');
      bcRepaint();
    });
  });
  main.querySelectorAll('[data-bc-filter]').forEach(function (b) {
    b.addEventListener('click', function () { BC.filter = b.dataset.bcFilter; bcRepaint(); });
  });
  main.querySelectorAll('[data-bc-text]').forEach(function (a) {
    a.addEventListener('click', function () {
      if (!(BC.text || '').trim() && !BC.img) { toast('اكتب الرسالة الأول', true); return; }
      setTimeout(function () { bcMark(a.dataset.bcText, true); bcRepaint(); }, 500);
    });
  });
  main.querySelectorAll('[data-bc-native]').forEach(function (b) {
    b.addEventListener('click', function () {
      var pid = b.dataset.bcNative;
      var p = get('patients', pid);
      if (!p) return;
      var num = bcDigits(p.phone);
      if (!num) { toast('رقم المريض مش واضح — عدله من صفحته', true); return; }
      var text = (BC.text || '').trim();
      if (!text && !BC.img) { toast('اكتب الرسالة الأول', true); return; }
      if (!bcNativeShare(pid, num, text)) {
        bcOpenWa(num, text);
        bcDownloadImg();
        bcMark(pid, true);
        bcRepaint();
      }
    });
  });
  main.querySelectorAll('[data-bc-save]').forEach(function (b) {
    b.addEventListener('click', bcDownloadImg);
  });
  main.querySelectorAll('[data-bc-undo]').forEach(function (b) {
    b.addEventListener('click', function () { bcMark(b.dataset.bcUndo, false); bcRepaint(); });
  });
}

/* ---------- lock / PIN ---------- */
var lockMode = 'entry', pinBuf = '', pinFirst = '';
function showLock(mode, msg) {
  document.getElementById('app').classList.add('hidden');
  document.getElementById('lock').classList.remove('hidden');
  lockMode = mode; pinBuf = ''; pinFirst = '';
  renderLock(msg || '');
}
function renderLock(msg, okMsg) {
  var b = document.getElementById('lockBody');
  if (lockMode === 'entry') {
    b.innerHTML =
      '<div class="pin-dots" id="dots">' + [0, 1, 2, 3].map(function (i) { return '<i class="' + (i < pinBuf.length ? 'on' : '') + '"></i>'; }).join('') + '</div>' +
      '<div class="pin-msg' + (okMsg ? ' ok' : '') + '" id="pinMsg" style="color:' +
        (okMsg ? '#0FA45C' : (/غلط|مش قادر|لازم|مش زي|لسه/.test(msg || '') ? '#DE3F35' : '#6B8095')) + '">' +
        esc(okMsg || msg || '') + '</div>' +
      '<div class="keypad">' +
        [1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (n) { return '<button data-k="' + n + '">' + n + '</button>'; }).join('') +
        '<button class="wide" data-k="back">⌫</button>' +
        '<button data-k="0">0</button>' +
        '<button class="wide" data-k="go" style="color:#0A6CF1">دخول</button>' +
      '</div>';
    b.querySelectorAll('[data-k]').forEach(function (btn) {
      btn.addEventListener('click', function () { keypad(btn.dataset.k); });
    });
  } else {
    var isChange = lockMode === 'change';
    b.innerHTML =
      (isChange ? '<div class="field"><label>الرقم السري الحالي</label><input class="pin-input" id="pOld" type="password" inputmode="numeric" maxlength="10"></div>' : '') +
      '<div class="field"><label>الرقم السري</label><input class="pin-input" id="pNew" type="password" inputmode="numeric" maxlength="10" placeholder="••••"></div>' +
      '<div class="field"><label>تأكيد الرقم السري</label><input class="pin-input" id="pNew2" type="password" inputmode="numeric" maxlength="10" placeholder="••••"></div>' +
      '<div class="pin-msg" id="pinMsg">' + esc(msg || '') + '</div>' +
      '<button class="btn wide" id="pSave">' + (isChange ? 'تغيير الرقم السري' : 'حفظ الرقم السري') + '</button>' +
      '<p class="small muted" style="margin:14px 0 0;text-align:center">الرقم ده هيتكتب على تليفونك وتليفون السكرتارية. خليه رقم سهل تفتكره ومتقولهوش لحد.</p>';
    b.querySelector('#pSave').addEventListener('click', function () {
      var np = (b.querySelector('#pNew').value || '').trim();
      var np2 = (b.querySelector('#pNew2').value || '').trim();
      var op = isChange ? (b.querySelector('#pOld').value || '').trim() : '';
      if (np.length < 4) { renderLock('الرقم السري لازم ٤ أرقام على الأقل'); return; }
      if (np !== np2) { renderLock('الرقمين مش زي بعض'); return; }
      savePin(np, op, isChange);
    });
  }
}
function keypad(k) {
  if (k === 'back') { pinBuf = pinBuf.slice(0, -1); }
  else if (k === 'go') { submitPin(); return; }
  else if (pinBuf.length < 10) { pinBuf += k; }
  var dots = document.getElementById('dots');
  if (dots) {
    var n = Math.max(4, pinBuf.length);
    dots.innerHTML = '';
    for (var i = 0; i < n; i++) {
      var el = document.createElement('i');
      if (i < pinBuf.length) el.className = 'on';
      dots.appendChild(el);
    }
  }
  if (pinBuf.length >= 4) {
    var m = document.getElementById('pinMsg');
    if (m && m.textContent.indexOf('غلط') >= 0) m.textContent = '';
  }
}
async function submitPin() {
  if (pinBuf.length < 4) { renderLock('اكتب ٤ أرقام على الأقل'); return; }
  var pin = pinBuf;
  ST.pin = pin;
  try {
    var j = await api({ action: 'status' });
    if (j && j.hasPin === false) {
      ST.pin = '';
      showLock('create', 'التطبيق لسه ما اتعملوش رقم سري — اختار رقم دلوقتي');
      return;
    }
    await unlock(pin);
  } catch (e) {
    if (e.code === 'locked') { ST.pin = ''; pinBuf = ''; renderLock('محاولات كتير غلط — استنى ' + Math.ceil((e.retryAfter || 900000) / 60000) + ' دقيقة'); return; }
    if (e.code === 'pin') {
      ST.pin = ''; pinBuf = '';
      renderLock(typeof e.attemptsLeft === 'number' && e.attemptsLeft > 0
        ? ('الرقم السري غلط — باقي ' + e.attemptsLeft + ' محاولات')
        : 'الرقم السري غلط');
      return;
    }
    var h = await sha256((ST.pinSalt || '') + ':' + pin);
    if (ST.pinHash && h === ST.pinHash) { await unlock(pin); return; }
    ST.pin = ''; pinBuf = '';
    renderLock('مش قادر أتأكد من الرقم — النت واقف');
  }
}
async function savePin(pin, oldPin, isChange) {
  try {
    var body = { action: 'setPin', pin: pin };
    if (isChange) body.oldPin = oldPin;
    var j = await api(body);
    if (j && j.ok === false) throw new Error(j.error || 'مش عارف أحفظ الرقم');
    await unlock(pin);
    toast('الرقم السري اتحفظ');
  } catch (e) {
    if (e.code === 'pin') renderLock('الرقم السري الحالي غلط');
    else renderLock('مش قادر أحفظ الرقم: ' + (e.message || ''));
  }
}
function localSalt() {
  var a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a).map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
}
async function unlock(pin) {
  ST.pin = pin;
  if (!ST.pinSalt) ST.pinSalt = localSalt();
  ST.pinHash = await sha256(ST.pinSalt + ':' + pin);
  save();
  document.getElementById('lock').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  ST.booted = true;
  if (!ST.route) go('#/cal'); else render();
  sync();
}
function lockNow(msg, wipe) {
  if (wipe) { ST.pin = ''; ST.pinHash = ''; ST.pinSalt = ''; save(); }
  showLock('entry', msg || '');
}
function openChangePin() {
  if (!ST.pin) { toast('سجل دخول الأول', true); return; }
  closeSheet();
  showLock('change', '');
  lockMode = 'change';
  renderLock('');
}

/* ---------- boot ---------- */
async function boot() {
  var saved = await kvGet('state');
  if (saved) {
    ST.data = saved.data || ST.data;
    ST.pending = saved.pending || [];
    ST.cursor = saved.cursor || 0;
    ST.device = saved.device || '';
    ST.pinSalt = saved.pinSalt || '';
    ST.pinHash = saved.pinHash || '';
    ST.lastSync = saved.lastSync || 0;
  }
  TYPES.forEach(function (t) { if (!ST.data[t]) ST.data[t] = {}; });
  if (!ST.device) { ST.device = 'd' + Math.random().toString(36).slice(2, 9); save(); }
  var sub = document.getElementById('brandSub');
  var s = settings();
  if (sub) sub.textContent = s.doctor || CFG.doctorName;
  setOnline(navigator.onLine !== false);

  showLock('entry', 'اكتب الرقم السري');
  try {
    var j = await api({ action: 'status' });
    if (j && j.hasPin === false) showLock('create', 'أول مرة: اختار رقم سري للتطبيق');
    else if (j && j.locked) renderLock('محاولات كتير غلط — استنى ' + Math.ceil((j.retryAfter || 0) / 60000) + ' دقيقة');
  } catch (e) { /* offline: keep entry screen */ }
}

function init() {
  document.querySelectorAll('.tab').forEach(function (b) {
    b.addEventListener('click', function () {
      var t = b.dataset.tab;
      go(t === 'cal' ? '#/cal' : '#/' + t);
    });
  });
  var backdrop = document.querySelector('.sheet-backdrop');
  if (backdrop) backdrop.addEventListener('click', closeSheet);
  window.addEventListener('hashchange', render);
  window.addEventListener('online', function () { setOnline(true); scheduleSync(300); });
  window.addEventListener('offline', function () { setOnline(false); });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && ST.booted) scheduleSync(400);
  });
  setInterval(function () { if (ST.booted && !document.hidden) sync(); }, 25000);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(function () { });
  }
  boot();
  bcRestore();
}
window.__APP = { ST: ST, sync: sync, settings: settings, all: all, exportBackup: exportBackup, api: api };

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();

})();
