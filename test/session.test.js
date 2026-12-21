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
      window.scrollTo = () => {}; window.Element.prototype.scrollTo = () => {};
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


const DATE = isoDaysAgo(0);
function open(win, type) {
  win.localStorage.removeItem('hf_draft_workouts');
  win.eval(`currentScreen = 'day'; currentDayTypeId = '${type}'; currentDayDate = '${DATE}'; watchShortcutRun = () => {}; renderStrengthDay('${type}', '${DATE}'); dayPaneGo(1, false); sessStart(); sessSkipMobility();`);
}
const nx = win => JSON.parse(win.eval('JSON.stringify((n => n && ({ id: n.exId, r: n.r, rd: n.rd }))(sessNext(sessState())))'));
const pane = win => win.document.getElementById('session-pane').textContent;
const J = (win, e) => JSON.parse(win.eval(`JSON.stringify(${e})`));
// Como en el teléfono: abre la lista y toca la opción.
function swap(win, from, to) {
  win.swapExercise(from);
  const modal = win.document.getElementById('modal-swap');
  assert.ok(modal.classList.contains('open'));
  [...modal.querySelectorAll('button')].find(b => (b.getAttribute('onclick') || '').includes(`'${to}')`)).click();
  assert.equal(modal.classList.contains('open'), false);
}
function runAll(win) {
  const seq = [];
  for (let i = 0; i < 80; i++) { const n = nx(win); if (!n) return seq; seq.push(n.id + '@' + n.rd); win.sessLogSet(); }
  throw new Error('la sesión no termina');
}

async function withApp(fn) {
  const dom = boot({ calls: [], failNotes: false });
  const win = dom.window;
  try { await ready(win); await fn(win); } finally { win.close(); }
}

test('cambiar ejercicio a mitad de superserie conserva las series y sigue alternando', () => withApp(async win => {
  open(win, 'empuje');
  while (nx(win).id !== 'lateral-raise-db') win.sessLogSet();
  win.sessLogSet(); win.sessLogSet(); // ronda 1: lateral + curl
  assert.deepEqual(nx(win), { id: 'lateral-raise-db', r: 1, rd: 1 });
  // cambia el SEGUNDO de la superserie
  swap(win, 'incline-db-curl', 'hammer-curl');
  assert.equal(J(win, "currentDraft.sets['incline-db-curl']").length, 1, 'la serie hecha se conserva');
  assert.equal(J(win, "currentDraft.sets['hammer-curl']").length, 2);
  assert.equal(J(win, "pacePlan().find(b => b.ids.includes('hammer-curl'))").ids.length, 3);
  assert.equal(win.eval('dayPaneIdx'), 1, 'sigue en Entrenar');
  const seq = runAll(win).slice(0, 4);
  assert.deepEqual(seq, ['lateral-raise-db@1', 'hammer-curl@1', 'lateral-raise-db@2', 'hammer-curl@2']);
}));

test('volver al original junta las series y el reemplazo muestra su propio nombre', () => withApp(async win => {
  open(win, 'piernas');
  const total = J(win, 'sessCounts(sessState())').total;
  swap(win, 'rdl', 'single-leg-rdl'); // sin series hechas: reemplaza
  assert.equal(win.eval("currentDraft.exercise_order.includes('rdl')"), false);
  assert.notEqual(win.sessExName('single-leg-rdl'), 'RDL con mancuernas');
  while (nx(win).id !== 'single-leg-rdl') win.sessLogSet();
  win.sessLogSet();
  swap(win, 'single-leg-rdl', 'rdl');
  win.sessLogSet();
  swap(win, 'rdl', 'single-leg-rdl');
  assert.deepEqual(J(win, "currentDraft.sets['single-leg-rdl'].map(s => [s.set_number, !!s.done])"), [[1, true], [2, false]]);
  assert.equal(J(win, 'sessCounts(sessState())').total, total, 'no se pierde ni se suma ninguna serie');
  runAll(win);
}));

test('un cambio sin confirmar ni series hechas no se rearma solo, y la nota pasa al reemplazo', () => withApp(async win => {
  open(win, 'empuje');
  win.updateExerciseNote('db-bench', 'banco ocupado');
  swap(win, 'db-bench', 'bench-press');
  assert.equal(win.eval("currentDraft.exercise_order.includes('bench-press')"), true);
  assert.match(win.eval("exerciseNoteText(currentDraft, 'bench-press')"), /banco ocupado/);
}));

test('descanso: −30, +30, cerca del final y en pausa', () => withApp(async win => {
  open(win, 'tiron');
  win.sessLogSet();
  const left = () => win.eval('(s => s.restEnd ? Math.round((s.restEnd - (s.pausedAt || Date.now())) / 1000) : null)(sessState())');
  assert.equal(left(), 180, "press inclinado: el descanso del plan (3')");
  win.sessAddRest(-30); assert.equal(left(), 150);
  win.sessAddRest(30); assert.equal(left(), 180);
  win.sessTogglePause(); win.sessAddRest(-30); assert.equal(left(), 150); win.sessTogglePause();
  for (let i = 0; i < 4; i++) win.sessAddRest(-30);
  assert.equal(left(), 30);
  win.sessAddRest(-30);
  assert.equal(left(), null, 'termina el descanso');
  assert.match(pane(win), /Serie hecha/);
}));

test('nota en Entrenar: se guarda al escribir y no se corta cuando termina el descanso', () => withApp(async win => {
  open(win, 'tiron');
  win.sessLogSet();
  const id = win.eval('currentDraft.exercise_order[0]');
  const inp = win.document.querySelector('#session-pane .sx-note-in');
  assert.equal(inp.dataset.noteEx, id, 'en el descanso la nota es del ejercicio recién hecho');
  inp.focus(); inp.value = 'molestó el hombro'; inp.dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.equal(win.eval(`exerciseNoteText(loadDraft('tiron', '${DATE}'), '${id}')`), 'molestó el hombro');
  assert.equal(win.document.querySelector(`#rutina-pane [data-note-ex="${id}"]`).value, 'molestó el hombro');
  win.eval('(s => { s.restEnd = Date.now() - 10; sessSave(s); })(sessState()); sessTick();');
  assert.equal(win.document.activeElement, inp, 'sigue escribiendo');
  assert.equal(win.document.getElementById('sess-count').textContent, '0:00');
  inp.blur(); win.sessTick();
  assert.match(pane(win), /Serie hecha/);
}));

test('después viene: muestra el bloque siguiente, con los dos de la superserie', () => withApp(async win => {
  open(win, 'empuje');
  while (nx(win).id !== 'technogym-row') win.sessLogSet();
  const up = win.document.getElementById('sess-upcoming').textContent;
  assert.match(up, /superserie/); assert.ok(up.includes(win.sessExName('lateral-raise-db')) && up.includes(win.sessExName('incline-db-curl')));
  runAll(win);
  assert.equal(win.document.getElementById('sess-upcoming'), null);
}));

test('reiniciar exige 1234 y no toca los entrenos guardados', () => withApp(async win => {
  win.saveWorkouts([{ type_id: 'tiron', date: isoDaysAgo(7), _synced: true, exercise_order: ['incline-db'], sets: { 'incline-db': [{ set_number: 1, weight: 30, reps: 8 }] } }]);
  open(win, 'tiron');
  win.sessLogSet();
  win.openSessionReset();
  const code = win.document.getElementById('reset-code'), go = win.document.getElementById('reset-go');
  const type = v => { code.value = v; code.dispatchEvent(new win.Event('input', { bubbles: true })); };
  assert.equal(go.disabled, true);
  type('1235'); assert.equal(go.disabled, true); win.sessReset();
  assert.ok(win.eval('sessState()'), 'sin el código no pasa nada');
  type('1234'); assert.equal(go.disabled, false); go.click();
  assert.equal(win.eval('sessState()'), null);
  assert.equal(J(win, 'sessCounts(null)').done, 0);
  assert.equal(J(win, 'loadWorkouts()').length, 1);
  assert.match(pane(win), /Iniciar entrenamiento/);
}));

test('las 4 rutinas se completan y cada ejercicio con alternativa abre opciones', () => withApp(async win => {
  for (const t of ['tiron', 'empuje', 'piernas', 'upper-c']) {
    open(win, t);
    for (const id of J(win, 'currentDraft.exercise_order')) if (id !== 'dead-hang') assert.ok(J(win, `swapOptions('${id}')`).length, `${t}/${id} sin alternativa`);
    const total = J(win, 'sessCounts(sessState())').total;
    assert.equal(runAll(win).length, total, t);
    win.eval('sessSave(null)');
  }
}));
