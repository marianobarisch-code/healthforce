const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const EXPECTED = {
  '2026-12-14': 'tiron',
  '2026-12-15': 'padel',
  '2026-12-16': 'empuje',
  '2026-12-17': 'piernas',
  '2026-12-18': 'z2',
  '2026-12-19': 'upper-c',
  '2026-12-20': 'rest'
};

function loadHtml() {
  let html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  html = html.replace(/<link rel="preconnect"[^>]*>/g, '');
  html = html.replace(/<link[^>]+href="https:\/\/fonts[^>]*>/g, '');
  html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/chart\.js@[^"]+"><\/script>/, '<script>window.Chart=function Chart(){this.destroy=function(){}};</script>');
  html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2"><\/script>/, '');
  html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/sortablejs@[^"]+"><\/script>/, '<script>window.Sortable={create(){return{destroy(){}}}};</script>');
  return html;
}

function boot() {
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', () => {});
  return new JSDOM(loadHtml(), {
    url: 'http://127.0.0.1:8080/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.scrollTo = () => {};
      window.fetch = async () => ({ ok: false, text: async () => '' });
      const empty = { data: [], error: null };
      const b = () => new Proxy({}, { get: (_t, prop) => prop === 'then' ? (res, rej) => Promise.resolve(empty).then(res, rej) : () => b() });
      window.supabase = {
        createClient: () => ({
          from: b,
          auth: {
            getSession: async () => ({ data: { session: null }, error: null }),
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
          },
          functions: { invoke: async () => ({ data: {}, error: null }) }
        })
      };
    }
  });
}

// Argentina es UTC-3 fijo. 22:00–23:59 local ya es el día siguiente en UTC.
function baInstant(iso, hh, mm) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh + 3, mm, 0));
}

test('la sesión del día sale del horario fijo, en hora de Buenos Aires', async () => {
  const dom = boot();
  const win = dom.window;
  try {
    const start = Date.now();
    while (Date.now() - start < 8000) {
      const login = win.document.getElementById('screen-login');
      if (login && login.classList.contains('active') && win.eval('typeof getDayPlan === "function"')) break;
      await new Promise(r => setTimeout(r, 20));
    }
    assert.equal(win.document.getElementById('app-version').textContent, '2026.12.15.1');
    assert.equal(win.eval('JSON.stringify(WEEKLY_SCHEDULE)'), JSON.stringify({
      1: 'tiron', 2: 'padel', 3: 'empuje', 4: 'piernas', 5: 'z2', 6: 'upper-c', 7: 'rest'
    }));

    for (const [iso, typeId] of Object.entries(EXPECTED)) {
      for (const [hh, mm] of [[15, 0], [22, 0], [23, 59]]) {
        win.__hfNow = baInstant(iso, hh, mm).toISOString();
        const utcDay = new Date(win.__hfNow).toISOString().slice(0, 10);
        assert.equal(win.todayStr(), iso, `${iso} ${hh}:${String(mm).padStart(2, '0')} BA (UTC ${utcDay})`);
        assert.equal(win.scheduledTypeId(win.todayStr()), typeId);
        const plan = win.eval('JSON.stringify(getDayPlan(' + JSON.stringify(iso) + '))');
        if (typeId === 'rest') assert.equal(plan, '[]');
        else assert.equal(plan, JSON.stringify([typeId]));
      }
    }

    // Lunes a la noche (UTC ya es martes): mañana sigue siendo pádel, no Lower.
    win.__hfNow = baInstant('2026-12-14', 22, 30).toISOString();
    assert.equal(win.todayStr(), '2026-12-14');
    assert.notEqual(new Date(win.__hfNow).toISOString().slice(0, 10), '2026-12-14');
    assert.equal(win.eval('JSON.stringify(getDayPlan("2026-12-15"))'), JSON.stringify(['padel']));

    win.saveWorkouts([]);
    assert.equal(win.eval('JSON.stringify(getDayPlan("2026-12-15"))'), JSON.stringify(['padel']));
    win.saveWorkouts([{ type_id: 'tiron', date: '2026-12-14', sets: { 'incline-db': [{ weight: 20, reps: 8, rpe: 3 }] } }]);
    assert.equal(win.eval('JSON.stringify(getDayPlan("2026-12-14"))'), JSON.stringify(['tiron']));
    assert.equal(win.eval('JSON.stringify(getDayPlan("2026-12-15"))'), JSON.stringify(['padel']));
    assert.equal(win.eval('JSON.stringify(getDayPlan("2026-12-17"))'), JSON.stringify(['piernas']));
    assert.equal(win.eval('JSON.stringify(dayItems("2026-12-15").map(i => i.type_id))'), JSON.stringify(['padel']));

    win.eval(`viewDate = '2026-12-14'`);
    assert.equal(win.weekRangeLabel(), '14 dic – 20 dic');

    win.saveWorkouts([{
      type_id: 'tiron', date: '2026-12-14', _synced: true,
      exercise_order: ['incline-db'],
      exercise_notes: { 'incline-db': 'nota de prueba' },
      sets: { 'incline-db': [{ set_number: 1, weight: 20, reps: 8, rpe: 3 }] }
    }]);
    win.showScreen('analytics');
    assert.equal(win.document.getElementById('history-toggle').open, true);
    assert.match(win.document.getElementById('history-list').textContent, /nota de prueba/);
    assert.ok(win.document.querySelector('[onclick="showScreen(\'analytics\')"]'));
  } finally {
    win.close();
  }
});
