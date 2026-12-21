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

const blocks = win => J(win, 'pacePlan().map(b => b.ids)');
const restOn = win => win.eval('!!(sessState() || {}).restEnd');

test('⚡ superserie en el descanso: une con el siguiente, sigue A → B → descanso y no toca el plan', () => withApp(async win => {
  open(win, 'piernas');
  const planAntes = J(win, "planFor('piernas').map(p => p.ss_group)");
  const totalAntes = J(win, 'sessSchedule(sessState()).total');
  win.sessLogSet(); // ATG serie 1 → descanso
  assert.ok(restOn(win));
  assert.match(pane(win), /Superserie con…/);
  win.openSsPicker('atg-split-squat');
  const opts = [...win.document.querySelectorAll('#modal-ss .sx-btn2')].map(b => b.textContent);
  assert.match(opts[0], /^RDL con mancuernas · el siguiente/, 'el siguiente primero');
  win.ssJoin('atg-split-squat', 'rdl');
  assert.equal(win.document.getElementById('modal-ss').classList.contains('open'), false);
  assert.deepEqual(blocks(win)[0], ['atg-split-squat', 'rdl']);
  assert.equal(restOn(win), false, 'el compañero de la ronda va sin descanso');
  assert.deepEqual(nx(win), { id: 'rdl', r: 0, rd: 0 });
  win.sessLogSet();
  assert.ok(restOn(win), 'después de B, descanso');
  win.sessSkipRest();
  win.sessLogSet();
  assert.equal(restOn(win), false, 'A → B sin descanso');
  assert.equal(nx(win).id, 'rdl');
  assert.match(pane(win), /Separar superserie/);
  assert.ok(J(win, 'sessSchedule(sessState()).total') < totalAntes, 'el pace se recalcula: la superserie ahorra un descanso por ronda');
  // Sobrevive recarga: queda en el borrador guardado
  const saved = J(win, `loadDraft('piernas', '${DATE}')`);
  assert.equal(saved.ss_overrides['atg-split-squat'], saved.ss_overrides.rdl);
  win.eval(`renderStrengthDay('piernas', '${DATE}')`);
  assert.deepEqual(blocks(win)[0], ['atg-split-squat', 'rdl']);
  assert.deepEqual(J(win, "planFor('piernas').map(p => p.ss_group)"), planAntes, 'training_plan intacto');
  const seq = runAll(win);
  assert.deepEqual(seq.slice(0, 3), ['rdl@1', 'atg-split-squat@2', 'rdl@2']);
}));

test('unir con uno que no es el siguiente lo trae al lado; separar en un toque vuelve a bloques sueltos', () => withApp(async win => {
  open(win, 'piernas');
  const carry = J(win, "currentDraft.exercise_order.find(id => id.startsWith('user-farmer-carry'))");
  win.ssJoin('atg-split-squat', carry);
  assert.deepEqual(J(win, 'currentDraft.exercise_order').slice(0, 3), ['atg-split-squat', carry, 'rdl']);
  assert.deepEqual(blocks(win)[0], ['atg-split-squat', carry]);
  win.ssSplit('atg-split-squat');
  assert.deepEqual(blocks(win).slice(0, 2), [['atg-split-squat'], [carry]]);
  assert.deepEqual(runAll(win).slice(0, 3), ['atg-split-squat@0', 'atg-split-squat@1', 'atg-split-squat@2']);
}));

test('separar una superserie del plan y cambiar un ejercicio unido conserva el bloque', () => withApp(async win => {
  open(win, 'empuje');
  assert.deepEqual(blocks(win).find(b => b.includes('lateral-raise-db')), ['lateral-raise-db', 'incline-db-curl']);
  win.ssSplit('incline-db-curl');
  assert.equal(blocks(win).filter(b => b.length > 1).length, 0);
  win.ssJoin('pallof-press', 'dead-bug');
  const alt = J(win, "swapOptions('dead-bug')")[0];
  swap(win, 'dead-bug', alt);
  assert.deepEqual(blocks(win).find(b => b.includes('pallof-press')), ['pallof-press', alt], 'el reemplazo hereda la superserie');
}));

test('Rutina: el 🔗 entre tarjetas une y separa, con etiquetas SS', () => withApp(async win => {
  open(win, 'piernas');
  win.dayPaneGo(0, false);
  const link = () => win.document.querySelector('#day-content .exercise-list .ss-link-row .ss-link-btn');
  assert.match(link().textContent, /unir/);
  link().click();
  assert.deepEqual(blocks(win)[0], ['atg-split-squat', 'rdl']);
  const tags = [...win.document.querySelectorAll('#day-content .exercise-card')].slice(0, 3).map(c => c.querySelector('.ss-lab').textContent);
  assert.deepEqual(tags, ['SS1', 'SS1', '']);
  assert.ok(win.document.querySelector('#day-content .exercise-card').classList.contains('superset'));
  assert.match(link().textContent, /separar/);
  link().click();
  assert.deepEqual(blocks(win)[0], ['atg-split-squat']);
  assert.equal(win.document.querySelectorAll('#day-content .exercise-card.superset').length, 0);
}));
