const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const USER_ID = '11111111-1111-4111-8111-111111111111';

function loadHtml() {
  let html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  html = html.replace(/<link rel="preconnect"[^>]*>/g, '');
  html = html.replace(/<link[^>]+href="https:\/\/fonts[^>]*>/g, '');
  html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/chart\.js@[^"]+"><\/script>/, '<script>window.Chart=function Chart(){this.destroy=function(){}};</script>');
  html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2"><\/script>/, '');
  html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/sortablejs@[^"]+"><\/script>/, '<script>window.Sortable={create(){return{destroy(){}}}};</script>');
  return html;
}

function boot(control) {
  control.session = {
    user: { id: USER_ID, email: 'mariano@example.com', user_metadata: { has_password: true } }
  };
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', () => {});
  return new JSDOM(loadHtml(), {
    url: 'http://127.0.0.1:8080/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.__hf = control;
      window.scrollTo = () => {};
      window.fetch = async () => ({ ok: false, text: async () => '' });
      window.supabase = { createClient: () => makeClient(control) };
    }
  });
}

function makeClient(control) {
  function query(table) {
    const state = { op: 'select', payload: null, filters: [] };
    function run(mode) {
      control.calls.push({ table, op: state.op, payload: state.payload && JSON.parse(JSON.stringify(state.payload)) });
      if (table === 'exercises' && state.op === 'select') return { data: [], error: null };
      if (table === 'exercises' && state.op === 'insert') return { data: null, error: null };
      if (table === 'workouts' && state.op === 'insert') {
        return mode === 'single'
          ? { data: { id: state.payload.id }, error: null }
          : { data: [state.payload], error: null };
      }
      if (table === 'workouts' && state.op === 'select') return { data: [], error: null };
      if (table === 'workout_sets' && state.op === 'select') return { data: [], error: null };
      if (table === 'workout_sets' && state.op === 'insert') {
        if (control.failNotes && state.payload.some(s => s.notes != null)) {
          control.failNotes = false;
          return { data: null, error: { message: 'column workout_sets.notes does not exist' } };
        }
        return { data: state.payload, error: null };
      }
      if (state.op === 'select') return mode === 'maybeSingle' ? { data: null, error: null } : { data: [], error: null };
      return { data: null, error: null };
    }
    const builder = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'then') return (res, rej) => Promise.resolve(run(null)).then(res, rej);
        if (typeof prop !== 'string') return undefined;
        return (...args) => {
          if (prop === 'insert' || prop === 'update' || prop === 'delete' || prop === 'upsert') {
            state.op = prop; state.payload = args[0];
          }
          if (prop === 'single' || prop === 'maybeSingle') return Promise.resolve(run(prop));
          return builder;
        };
      }
    });
    return builder;
  }
  return {
    auth: {
      getSession: async () => ({ data: { session: control.session }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
    },
    functions: { invoke: async () => ({ data: {}, error: null }) },
    from: (table) => query(table)
  };
}

function isoDaysAgo(n) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - n);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

async function ready(win) {
  const start = Date.now();
  while (Date.now() - start < 8000) {
    try { if (win.eval('typeof parseLoggedNumber === "function" && currentSession && currentSession.user')) return; } catch (e) {}
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error('la app no cargó');
}

test('pesos con coma, notas, copia hacia adelante, última vez y color de ritmo', async () => {
  const control = { calls: [], failNotes: false };
  const dom = boot(control);
  const win = dom.window;
  try {
    await ready(win);
    assert.equal(win.document.getElementById('app-version').textContent, '2026.12.21.5');
    assert.equal(win.parseLoggedNumber('22,5'), 22.5);
    assert.equal(win.parseLoggedNumber('22.5'), 22.5);
    assert.equal(win.parseLoggedNumber(''), '');

    const html = win.renderSets('incline-db', [{ set_number: 1, weight: '', reps: '', rpe: '' }], null);
    assert.match(html, /inputmode="decimal"/);
    assert.match(html, /type="text"/);
    assert.equal(/parseInt\(/.test(html), false);

    win.eval(`
      currentDayTypeId = 'empuje';
      currentDayDate = '2026-12-14';
      currentDraft = { type_id: 'empuje', date: '2026-12-14', exercise_order: ['incline-db'], exercise_notes: {}, sets: { 'incline-db': [
        { set_number: 1, weight: 36, reps: '', rpe: '' },
        { set_number: 2, weight: 36, reps: '', rpe: '' },
        { set_number: 3, weight: 36, reps: '', rpe: '', done: true },
        { set_number: 4, weight: 36, reps: '', rpe: '' }
      ] } };
    `);
    win.updateSet('incline-db', 0, 'weight', '22,5');
    let sets = win.eval('JSON.stringify(currentDraft.sets["incline-db"].map(s => s.weight))');
    assert.equal(sets, JSON.stringify([22.5, 22.5, 36, 22.5]));
    win.updateSet('incline-db', 1, 'weight', '32');
    sets = win.eval('JSON.stringify(currentDraft.sets["incline-db"].map(s => s.weight))');
    assert.equal(sets, JSON.stringify([22.5, 32, 36, 32]));
    win.updateSet('incline-db', 0, 'reps', '8');
    const reps = win.eval('JSON.stringify(currentDraft.sets["incline-db"].map(s => s.reps))');
    assert.equal(reps, JSON.stringify(['8', '', '', '']));

    win.updateExerciseNote('incline-db', 'left shoulder hurts on the last rep');
    assert.equal(win.eval('currentDraft.exercise_notes["incline-db"]'), 'left shoulder hurts on the last rep');

    const workout = win.eval(`({
      type_id: 'empuje', date: '2026-12-14', notes: '',
      exercise_order: ['incline-db'],
      exercise_notes: { 'incline-db': 'left shoulder hurts on the last rep' },
      sets: { 'incline-db': [{ set_number: 1, weight: '22,5', reps: 8, rpe: 3 }] }
    })`);
    control.failNotes = true;
    await win.pushWorkoutToServer(workout);
    const inserts = control.calls.filter(c => c.table === 'workout_sets' && c.op === 'insert');
    assert.equal(inserts.length, 2, 'si la columna notes falla, reintenta sin romper el sync');
    assert.equal(inserts[0].payload[0].weight_kg, 22.5);
    assert.equal(inserts[0].payload[0].notes, 'left shoulder hurts on the last rep');
    assert.equal(inserts[1].payload[0].notes, undefined);
    assert.equal(win.eval('currentDraft.exercise_notes["incline-db"]'), 'left shoulder hurts on the last rep');

    const past = isoDaysAgo(3);
    win.saveWorkouts([{
      type_id: 'empuje', date: past, _synced: true,
      exercise_order: ['incline-db'],
      exercise_notes: { 'incline-db': 'left shoulder hurts on the last rep' },
      sets: { 'incline-db': [{ set_number: 1, weight: 22.5, reps: 10, rpe: 3 }, { set_number: 2, weight: 22.5, reps: 8, rpe: 3 }] }
    }]);
    const ref = win.lastTimeReference('incline-db', isoDaysAgo(0));
    assert.match(ref, /hace 3 días/);
    assert.match(ref, /22\.5×10/);
    assert.match(ref, /22\.5×8/);
    win.renderHistory();
    assert.match(win.document.getElementById('history-list').textContent, /left shoulder hurts on the last rep/);

    const pace = (delta) => win.sessPaceText({ delta, total: 4000, endAt: Date.now() });
    assert.equal(pace(0).band, 'green');
    assert.equal(pace(0).col, 'var(--success)');
    assert.equal(pace(-90).band, 'green');
    assert.equal(pace(9 * 60).band, 'yellow');
    assert.equal(pace(9 * 60).col, 'var(--gold)');
    assert.equal(pace(10 * 60).band, 'yellow');
    assert.equal(pace(10 * 60 + 1).band, 'red');
    assert.equal(pace(11 * 60).col, 'var(--danger)');
  } finally {
    win.close();
  }
});
