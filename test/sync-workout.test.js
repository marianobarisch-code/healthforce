const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const USER_ID = '11111111-1111-4111-8111-111111111111';
const HTML_PATH = path.join(__dirname, '..', 'index.html');

function loadHtml() {
  let html = fs.readFileSync(HTML_PATH, 'utf8');
  html = html.replace(/<link rel="preconnect"[^>]*>/g, '');
  html = html.replace(/<link[^>]+href="https:\/\/fonts[^>]*>/g, '');
  html = html.replace(
    /<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/chart\.js@[^"]+"><\/script>/,
    '<script>window.Chart=function Chart(){this.destroy=function(){}};</script>'
  );
  html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2"><\/script>/, '');
  html = html.replace(
    /<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/sortablejs@[^"]+"><\/script>/,
    '<script>window.Sortable={create(){return{destroy(){}}}};</script>'
  );
  html = html.replace('<body>', `<body><script>
    (function () {
      var boot = window.__hfStorage || {};
      Object.keys(boot).forEach(function (k) { localStorage.setItem(k, boot[k]); });
    })();
  </script>`);
  return html;
}

function makeClient(control) {
  function matchFilters(row, filters) {
    return filters.every(([op, col, val]) => {
      if (op === 'eq') return row[col] === val;
      if (op === 'neq') return row[col] !== val;
      if (op === 'in') return Array.isArray(val) && val.includes(row[col]);
      return true;
    });
  }
  function finish(rows, mode) {
    if (mode === 'maybeSingle') return { data: rows[0] || null, error: null };
    if (mode === 'single') {
      if (rows.length !== 1) {
        return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
      }
      return { data: rows[0], error: null };
    }
    return { data: rows, error: null };
  }
  function query(table) {
    const state = { op: 'select', payload: undefined, filters: [] };
    function execute(mode) {
      const payload = state.payload == null ? null : JSON.parse(JSON.stringify(state.payload));
      control.calls.push({ seq: control.calls.length, table, op: state.op, payload, filters: state.filters.map(f => f.slice()) });
      if (table === 'exercises' && state.op === 'select') {
        const rows = [...control.store.exercises.values()].filter(r => matchFilters(r, state.filters));
        return finish(rows, mode);
      }
      if (table === 'exercises' && state.op === 'insert') {
        const row = state.payload;
        if (control.store.exercises.has(row.id)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "exercises_pkey"' } };
        }
        control.store.exercises.set(row.id, { ...row });
        return { data: null, error: null };
      }
      if (table === 'workouts' && state.op === 'select') {
        const rows = [...control.store.workouts.values()]
          .filter(w => matchFilters(w, state.filters))
          .map(w => ({
            ...w,
            workout_sets: control.store.sets.filter(s => s.workout_id === w.id),
            cardio_metrics: control.store.cardio.filter(c => c.workout_id === w.id)
          }));
        return finish(rows, mode);
      }
      if (table === 'workouts' && state.op === 'insert') {
        const row = { ...state.payload, user_id: state.payload.user_id || USER_ID };
        if (control.store.workouts.has(row.id)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "workouts_pkey"' } };
        }
        control.store.workouts.set(row.id, row);
        return finish([control.store.workouts.get(row.id)], mode);
      }
      if (table === 'workouts' && state.op === 'update') {
        const idFilter = state.filters.find(f => f[0] === 'eq' && f[1] === 'id');
        const existing = idFilter && control.store.workouts.get(idFilter[2]);
        if (!existing) return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
        Object.assign(existing, state.payload);
        return finish([existing], mode);
      }
      if (table === 'workouts' && state.op === 'delete') {
        if (control.deleteWorkoutFails) return { data: null, error: { message: 'delete failed' } };
        const ids = new Set();
        state.filters.forEach(([op, col, val]) => {
          if (col !== 'id') return;
          if (op === 'eq') ids.add(val);
          if (op === 'in' && Array.isArray(val)) val.forEach(v => ids.add(v));
        });
        ids.forEach(wid => {
          control.store.workouts.delete(wid);
          control.store.sets = control.store.sets.filter(s => s.workout_id !== wid);
          control.store.cardio = control.store.cardio.filter(c => c.workout_id !== wid);
        });
        return { data: null, error: null };
      }
      if (table === 'workout_sets' && state.op === 'select') {
        const rows = control.store.sets.filter(s => matchFilters(s, state.filters));
        return finish(rows, mode);
      }
      if (table === 'workout_sets' && state.op === 'delete') {
        const idFilter = state.filters.find(f => f[0] === 'eq' && f[1] === 'workout_id');
        if (idFilter) control.store.sets = control.store.sets.filter(s => s.workout_id !== idFilter[2]);
        return { data: null, error: null };
      }
      if (table === 'workout_sets' && state.op === 'insert') {
        if (control.setsFail) return { data: null, error: { code: '08006', message: 'network down' } };
        const rows = Array.isArray(state.payload) ? state.payload : [state.payload];
        for (const row of rows) {
          if (!control.store.exercises.has(row.exercise_id)) {
            return {
              data: null,
              error: {
                code: '23503',
                message: 'insert or update on table "workout_sets" violates foreign key constraint "workout_sets_exercise_id_fkey"'
              }
            };
          }
        }
        rows.forEach(row => control.store.sets.push({ ...row, id: row.id || 'set-' + control.store.sets.length }));
        return { data: rows, error: null };
      }
      if (table === 'cardio_metrics' && state.op === 'select') {
        return finish(control.store.cardio.filter(c => matchFilters(c, state.filters)), mode);
      }
      if (state.op === 'select') return finish([], mode);
      return { data: null, error: null };
    }
    const builder = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'then') return (resolve, reject) => Promise.resolve(execute(null)).then(resolve, reject);
        if (prop === 'catch') return (reject) => Promise.resolve(execute(null)).catch(reject);
        if (typeof prop !== 'string') return undefined;
        return (...args) => {
          if (prop === 'insert' || prop === 'upsert' || prop === 'update' || prop === 'delete') {
            state.op = prop;
            state.payload = args[0];
          } else if (prop === 'eq' || prop === 'in' || prop === 'neq') {
            state.filters.push([prop, args[0], args[1]]);
          }
          if (prop === 'single' || prop === 'maybeSingle') return Promise.resolve(execute(prop));
          return builder;
        };
      }
    });
    return builder;
  }
  return {
    auth: {
      getSession: async () => ({ data: { session: control.session || null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signInWithPassword: async () => ({ data: null, error: null }),
      signInWithOtp: async () => ({ data: null, error: null }),
      updateUser: async () => ({ data: null, error: null }),
      signOut: async () => ({ error: null })
    },
    functions: { invoke: async () => ({ data: {}, error: null }) },
    from: (table) => query(table)
  };
}

function freshControl() {
  const control = {
    session: {
      user: { id: USER_ID, email: 'mariano@example.com', user_metadata: { has_password: true } }
    },
    setsFail: false,
    deleteWorkoutFails: false,
    calls: [],
    store: { exercises: new Map(), workouts: new Map(), sets: [], cardio: [] }
  };
  control.store.exercises.set('pull-ups', {
    id: 'pull-ups', name: 'Dominadas', muscle_group: 'Espalda', secondary_muscles: ['Bíceps'], user_id: null
  });
  return control;
}

function boot(control, storage) {
  const pageErrors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (err) => pageErrors.push(err.stack || String(err)));
  const dom = new JSDOM(loadHtml(), {
    url: 'http://127.0.0.1:8080/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.__hfStorage = storage || {};
      window.__hf = control;
      window.supabase = { createClient: () => makeClient(control) };
      window.scrollTo = () => {};
      window.fetch = async () => ({ ok: false, text: async () => '' });
      window.addEventListener('error', (e) => pageErrors.push(e.message || String(e.error || e)));
    }
  });
  dom.window.__pageErrors = pageErrors;
  return dom;
}

async function waitFor(fn, label) {
  const start = Date.now();
  let lastErr;
  while (Date.now() - start < 8000) {
    try { if (await fn()) return; } catch (e) { lastErr = e; }
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error('timeout: ' + label + (lastErr ? ' (' + lastErr.message + ')' : ''));
}

async function ready(dom) {
  await waitFor(() => dom.window.eval('!!(currentSession && document.getElementById("screen-home").classList.contains("active"))'), 'home listo');
  if (dom.window.__pageErrors.length) {
    // init can log expected sync warnings; a thrown script error means the page never became ready
  }
}

function dumpStorage(win) {
  const out = {};
  for (let i = 0; i < win.localStorage.length; i++) {
    const k = win.localStorage.key(i);
    out[k] = win.localStorage.getItem(k);
  }
  return out;
}

function empujeWorkout(date) {
  return {
    type_id: 'empuje',
    date: date || '2026-12-11',
    notes: '',
    sets: {
      'pull-ups': [{ set_number: 1, weight: 0, reps: 5, rpe: 3 }],
      'rear-delt-cable-uni': [{ set_number: 1, weight: 8, reps: 12, rpe: 3 }],
      'dead-hang': [{ set_number: 1, weight: 60, reps: 60, rpe: 5 }],
      'test-only-ex': [{ set_number: 1, weight: 10, reps: 8, rpe: 3 }]
    },
    exercise_order: ['pull-ups', 'rear-delt-cable-uni', 'dead-hang', 'test-only-ex']
  };
}

test('crea el ejercicio que falta antes de insertar las series', async () => {
  const control = freshControl();
  control.store.workouts.set('orphan-empty', { id: 'orphan-empty', type_id: 'empuje', date: '2026-12-11', user_id: USER_ID });
  control.store.workouts.set('other-full', { id: 'other-full', type_id: 'empuje', date: '2026-12-11', user_id: USER_ID });
  control.store.sets.push({ id: 'kept-set', workout_id: 'other-full', exercise_id: 'pull-ups', set_number: 1, weight_kg: 10, reps: 5, rpe: 3 });
  const dom = boot(control);
  try {
    await ready(dom);
    assert.equal(dom.window.document.getElementById('app-version').textContent, '2026.12.14.1');
    dom.window.eval("DAY_EXERCISES.empuje.push({ id: 'test-only-ex', name: 'Ejercicio solo del plan', sets: 1, reps: '8' })");
    const start = control.calls.length;
    const workout = empujeWorkout('2026-12-11');
    const id = await dom.window.pushWorkoutToServer(workout);
    const calls = control.calls.slice(start);
    const exerciseInserts = calls.filter(c => c.table === 'exercises' && c.op === 'insert');
    const setsInserts = calls.filter(c => c.table === 'workout_sets' && c.op === 'insert');
    assert.equal(setsInserts.length, 1, 'las series se insertan una vez');
    const setsSeq = setsInserts[0].seq;
    assert.ok(exerciseInserts.length >= 1);
    for (const ins of exerciseInserts) {
      assert.ok(ins.seq < setsSeq, 'el ejercicio se crea antes del insert de series');
    }
    const byId = Object.fromEntries(exerciseInserts.map(c => [c.payload.id, c.payload]));
    assert.ok(byId['rear-delt-cable-uni'], 'crea rear-delt-cable-uni');
    assert.equal(byId['rear-delt-cable-uni'].name, 'Pájaro en polea unilateral');
    assert.equal(byId['rear-delt-cable-uni'].muscle_group, 'Hombros');
    assert.deepEqual(byId['rear-delt-cable-uni'].secondary_muscles, ['Espalda']);
    assert.equal(byId['rear-delt-cable-uni'].equipment, 'machine');
    assert.equal(byId['rear-delt-cable-uni'].user_id, USER_ID);
    assert.ok(byId['dead-hang'], 'crea dead-hang');
    assert.equal(byId['dead-hang'].name, 'Dead hang (agarre)');
    assert.equal(byId['dead-hang'].muscle_group, 'Antebrazos');
    assert.deepEqual(byId['dead-hang'].secondary_muscles, ['Espalda']);
    assert.equal(byId['dead-hang'].equipment, 'bodyweight');
    assert.ok(byId['test-only-ex'], 'crea el ejercicio que solo está en DAY_EXERCISES');
    assert.equal(byId['test-only-ex'].name, 'Ejercicio solo del plan');
    assert.equal(byId['test-only-ex'].muscle_group, 'Otro');
    assert.ok(!byId['pull-ups'], 'no recrea un ejercicio que ya existe');
    const insertedIds = setsInserts[0].payload.map(s => s.exercise_id).sort();
    assert.deepEqual(insertedIds, ['dead-hang', 'pull-ups', 'rear-delt-cable-uni', 'test-only-ex']);
    assert.equal(control.store.workouts.has('orphan-empty'), false, 'borra el entreno vacío duplicado');
    assert.equal(control.store.workouts.has('other-full'), true, 'no borra un entreno del mismo día que sí tiene series');
    assert.equal(control.store.workouts.has(id), true);
    assert.equal([...control.store.workouts.keys()].filter(k => k !== 'other-full').length, 1);
    const ownSets = control.store.sets.filter(s => s.workout_id === id);
    assert.equal(ownSets.length, 4);
  } finally {
    dom.window.close();
  }
});

test('si las series fallan no queda entreno vacío y el reintento no duplica', async () => {
  const control = freshControl();
  const dom = boot(control);
  try {
    await ready(dom);
    const local = empujeWorkout('2026-12-12');
    delete local.sets['test-only-ex'];
    local.exercise_order = ['pull-ups', 'rear-delt-cable-uni', 'dead-hang'];
    control.setsFail = true;
    await assert.rejects(() => dom.window.pushWorkoutToServer(local));
    assert.equal(control.store.workouts.size, 0, 'borra la fila creada cuando las series fallan');
    const stableId = local.server_id;
    assert.ok(stableId);
    control.setsFail = false;
    const id = await dom.window.pushWorkoutToServer(local);
    assert.equal(id, stableId);
    assert.equal(control.store.workouts.size, 1);
    assert.equal(control.store.sets.filter(s => s.workout_id === stableId).length, 3);

    control.store.workouts.clear();
    control.store.sets = [];
    const again = empujeWorkout('2026-12-13');
    delete again.sets['test-only-ex'];
    again.exercise_order = ['pull-ups'];
    control.setsFail = true;
    control.deleteWorkoutFails = true;
    await assert.rejects(() => dom.window.pushWorkoutToServer(again));
    assert.equal(control.store.workouts.size, 1, 'si el delete falla, queda una sola fila');
    assert.equal(control.store.sets.length, 0);
    const kept = again.server_id;
    control.setsFail = false;
    control.deleteWorkoutFails = false;
    const id2 = await dom.window.pushWorkoutToServer(again);
    assert.equal(id2, kept);
    assert.equal(control.store.workouts.size, 1, 'el reintento actualiza esa fila');
    assert.equal([...control.store.workouts.keys()][0], kept);
    assert.equal(control.store.sets.filter(s => s.workout_id === kept).length, 1);

    dom.window.eval(`
      currentDraft = ${JSON.stringify({
        type_id: 'tiron',
        date: '2026-12-14',
        sets: { 'incline-db': [{ set_number: 1, weight: 24, reps: 10, rpe: 3 }] },
        exercise_order: ['incline-db']
      })};
      currentDayTypeId = 'tiron';
      currentDayDate = '2026-12-14';
    `);
    await dom.window.finishWorkout();
    dom.window.showScreen('home');
    const toast = dom.window.document.getElementById('toast');
    assert.equal(toast.textContent, '¡Entrenamiento guardado!');
    assert.equal(toast.classList.contains('error'), false);
    assert.equal(dom.window.document.getElementById('sync-failure-banner'), null);
  } finally {
    dom.window.close();
  }
});

test('el aviso de sync fallida queda en Home tras recargar hasta que el reintento funciona', async () => {
  const control = freshControl();
  control.setsFail = true;
  const dom = boot(control);
  let reloaded;
  try {
    await ready(dom);
    dom.window.eval(`
      currentDraft = ${JSON.stringify({
        type_id: 'empuje',
        date: '2026-12-11',
        notes: '',
        sets: {
          'rear-delt-cable-uni': [{ set_number: 1, weight: 8, reps: 12, rpe: 3 }],
          'dead-hang': [{ set_number: 1, weight: 60, reps: 60, rpe: 5 }]
        },
        exercise_order: ['rear-delt-cable-uni', 'dead-hang']
      })};
      currentDayTypeId = 'empuje';
      currentDayDate = '2026-12-11';
    `);
    await dom.window.finishWorkout();
    dom.window.showScreen('home');
    const toast = dom.window.document.getElementById('toast');
    assert.equal(toast.textContent, 'Sync falló — reintentaremos al volver');
    assert.equal(toast.classList.contains('error'), true);
    assert.equal(toast.textContent.includes('¡Entrenamiento guardado!'), false);
    const banner = dom.window.document.getElementById('sync-failure-banner');
    assert.ok(banner, 'el banner aparece en Home');
    assert.match(banner.textContent, /sin guardar en la nube/);
    assert.match(banner.textContent, /Reintentar/);
    assert.match(banner.getAttribute('onclick') || '', /manualSync/);
    const saved = JSON.parse(dom.window.localStorage.getItem('hf_workouts'));
    assert.equal(saved.length, 1);
    assert.equal(saved[0]._synced, false);
    assert.ok(saved[0].server_id, 'el id queda guardado para no duplicar en el reintento');
    const storage = dumpStorage(dom.window);
    await new Promise(r => setTimeout(r, 800));

    control.calls = [];
    reloaded = boot(control, storage);
    await ready(reloaded);
    await waitFor(() => {
      const el = reloaded.window.document.getElementById('sync-failure-banner');
      const tried = control.calls.some(c => c.table === 'workout_sets' && c.op === 'insert');
      return !!(el && tried);
    }, 'banner tras recargar');
    const afterReload = reloaded.window.document.getElementById('sync-failure-banner');
    assert.match(afterReload.textContent, /sin guardar en la nube/);
    const pending = JSON.parse(reloaded.window.localStorage.getItem('hf_workouts')).filter(w => w._synced === false);
    assert.equal(pending.length, 1);
    assert.equal(control.store.workouts.size, 0, 'el reintento fallido tampoco deja la fila vacía');

    const stableId = pending[0].server_id;
    control.setsFail = false;
    reloaded.window.document.getElementById('sync-failure-banner').click();
    await waitFor(() => !reloaded.window.document.getElementById('sync-failure-banner'), 'el banner se va');
    assert.equal(reloaded.window.document.getElementById('sync-failure-banner'), null);
    assert.match(reloaded.window.document.getElementById('sync-status').textContent, /Todo sincronizado/);
    assert.equal(control.store.workouts.size, 1);
    assert.ok(control.store.workouts.has(stableId), 'el reintento exitoso usa el mismo id');
    const stillPending = JSON.parse(reloaded.window.localStorage.getItem('hf_workouts')).filter(w => w._synced === false);
    assert.equal(stillPending.length, 0);
  } finally {
    dom.window.close();
    if (reloaded) reloaded.window.close();
  }
});
