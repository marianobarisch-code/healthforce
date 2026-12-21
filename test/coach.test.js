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


// Base simulada en memoria: filtra, ordena y actualiza como las tablas del coach. Datos inventados.
function makeClient(db) {
  const query = table => {
    const st = { op: 'select', f: [], payload: null, order: null };
    const run = () => {
      db.calls.push({ table, op: st.op, payload: st.payload });
      if (db.offline) return { data: null, error: { message: 'Failed to fetch' } };
      let rows = (db[table] || []).filter(r => st.f.every(fn => fn(r)));
      if (st.op === 'update') {
        if (db.failUpdate) return { data: null, error: { message: 'boom' } };
        rows.forEach(r => Object.assign(r, st.payload));
      }
      if (st.order) rows = rows.slice().sort((a, b) => (a[st.order] > b[st.order] ? 1 : -1));
      return { data: JSON.parse(JSON.stringify(rows)), error: null };
    };
    const b = {
      select: () => b, order: k => { st.order = st.order || k; return b; },
      eq: (k, v) => { st.f.push(r => r[k] === v); return b; },
      in: (k, vs) => { st.f.push(r => vs.includes(r[k])); return b; },
      update: p => { st.op = 'update'; st.payload = p; return b; },
      insert: p => { st.op = 'insert'; st.payload = p; return b; }, delete: () => { st.op = 'delete'; return b; },
      limit: () => b, gte: (k, v) => { st.f.push(r => r[k] >= v); return b; }, lte: () => b, not: () => b, is: () => b, neq: () => b,
      single: async () => ({ data: null, error: null }), maybeSingle: async () => ({ data: null, error: null }),
      then: (ok, ko) => new Promise(r => setTimeout(r, 2)).then(run).then(res => db.slowRead && st.op === 'select' ? new Promise(r => setTimeout(() => r(res), db.slowRead)) : res).then(ok, ko)
    };
    return b;
  };
  return {
    auth: {
      getSession: async () => ({ data: { session: { user: { id: USER_ID, email: 'a@example.com', user_metadata: { has_password: true } } } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
    },
    functions: { invoke: async (name, opts) => { db.calls.push({ table: 'fn:' + name, op: 'invoke', payload: opts && opts.body }); return name === 'weight-ingest' && opts && opts.body && opts.body.accion === 'nueva-llave' ? { data: { llave: 'hf_' + 'k'.repeat(43) }, error: null } : { data: {}, error: null }; } },
    storage: { from: bucket => ({ createSignedUrl: async (path, sec) => { db.signed.push([bucket, path, sec]); return { data: { signedUrl: 'https://example.test/' + path }, error: null }; } }) },
    from: query
  };
}
// Miércoles 16/12/2026, 15:00 en Buenos Aires
const NOW = '2026-12-16T18:00:00Z', HOY = '2026-12-16', MAN = '2026-12-17';
async function app(db, fn, storage = {}) {
  Object.assign(db, { calls: [], signed: [] });
  const vc = new VirtualConsole(); const errors = []; vc.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) errors.push(e.message); });
  const dom = new JSDOM(loadHtml(), {
    url: 'http://127.0.0.1:8080/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.scrollTo = () => {}; w.Element.prototype.scrollTo = () => {}; w.__hfNow = NOW;
      w.fetch = async () => ({ ok: false, text: async () => '' });
      w.supabase = { createClient: () => makeClient(db) };
      Object.entries(storage).forEach(([k, v]) => w.localStorage.setItem(k, v));
    }
  });
  const win = dom.window;
  try {
    for (let i = 0; i < 400; i++) { try { if (win.eval('currentSession && currentSession.user && lastCoachLoad > 0')) break; } catch (e) {} await wait(10); }
    await wait(80);
    await fn(win);
    assert.deepEqual(errors, []);
  } finally { win.close(); }
}
const wait = ms => new Promise(r => setTimeout(r, ms));
const J = (win, e) => JSON.parse(win.eval(`JSON.stringify(${e})`));
const text = (win, id) => win.document.getElementById(id).textContent.replace(/\s+/g, ' ');

// El plan del código, pasado a filas de la tabla
const CODE = (() => { const h = loadHtml(), i = h.indexOf('const DAY_EXERCISES = {'), j = h.indexOf('\n};', i); return new Function(h.slice(i, j + 3) + '; return DAY_EXERCISES')(); })();
const rowsFor = (types, version = 1, from = '2026-12-16') => types.flatMap(type_id => CODE[type_id].map((e, i) => ({
  id: `${type_id}-${version}-${i}`, type_id, position: i + 1, exercise_id: e.id, display_name: e.name ?? null, sets: e.sets, reps: e.reps, rir: e.rir, rest: e.rest ?? null,
  aprox: e.aprox ?? 0, ss_group: e.ss_group ?? null, notes: e.notes ?? null, why: e.why ?? null, pending_confirmation: false, active: true, version, effective_from: from
})));
const DAYS = ['tiron', 'empuje', 'piernas', 'upper-c'];

test('plan: la tabla da lo mismo que el código y los días viejos siguen saliendo del código', () => app({ training_plan: rowsFor(DAYS).reverse() }, async win => {
  const norm = l => l.map(e => [e.id, e.name || null, e.sets, e.reps || '', e.rir || '', e.rest || '', e.aprox || 0, e.ss_group ?? null, e.notes || '', e.why || '']);
  for (const t of DAYS) {
    assert.ok(J(win, `!!coachPlanMap()['${t}']`), t + ' viene de la tabla');
    const want = norm(CODE[t]).map(r => r.map(v => typeof v === 'string' ? v.replace(/</g, '&lt;') : v));
    assert.deepEqual(norm(J(win, `dayPrescription('${t}', '${HOY}')`)), want);
  }
  for (const t of ['free', 'day1', 'day4', 'upper-a', 'upper-b']) assert.deepEqual(J(win, `planFor('${t}')`), JSON.parse(JSON.stringify(CODE[t])));
}));

test('plan: usa la versión vigente más alta, ignora futuras y marca lo pendiente de confirmar', () => {
  const v2 = rowsFor(['tiron'], 2); v2[0].sets = 5; v2[0].pending_confirmation = true;
  const v3 = rowsFor(['tiron'], 3, '2026-12-20'); v3[0].sets = 9;
  return app({ training_plan: [...rowsFor(DAYS), ...v2, ...v3] }, async win => {
    assert.equal(J(win, "planFor('tiron')[0].sets"), 5);
    assert.equal(J(win, "planFor('empuje')").length, CODE.empuje.length);
    win.openDay('tiron', HOY);
    assert.equal(win.document.querySelectorAll('#rutina-pane .pending-tag').length, 1);
    win.eval("buildCoachPlan(readPlanCache().rows, '2026-12-20')");
    assert.equal(J(win, "buildCoachPlan(readPlanCache().rows, '2026-12-20').tiron[0].sets"), 9);
  });
});

test('plan sin conexión: usa la caché; sin caché, el código; nunca queda vacío', async () => {
  const rows = rowsFor(DAYS); rows[0].sets = 6;
  let saved;
  await app({ training_plan: rows }, async win => { saved = win.localStorage.getItem('hf_training_plan'); });
  await app({ offline: true }, async win => { assert.equal(J(win, "planFor('tiron')[0].sets"), 6); }, { hf_training_plan: saved });
  for (const bad of [null, '{roto', '{"rows":[{"type_id":"tiron","sets":null}]}']) await app({ offline: true }, async win => {
    for (const t of DAYS) { win.openDay(t, HOY); assert.equal(win.document.querySelectorAll('#rutina-pane .exercise-card').length, CODE[t].length, t); }
  }, bad ? { hf_training_plan: bad } : {});
  await app({ training_plan: [] }, async win => { assert.equal(J(win, "planFor('tiron')[0].sets"), 6, 'una respuesta vacía no borra la copia buena'); }, { hf_training_plan: saved });
});

test('plan: con el día abierto no cambia en el medio; entra al volver a abrirlo, sin pisar lo cargado', () => {
  const db = { training_plan: rowsFor(DAYS) };
  return app(db, async win => {
    win.openDay('tiron', HOY);
    db.training_plan[0].sets = 5;
    await win.refreshCoachData(true);
    assert.equal(J(win, "planFor('tiron')[0].sets"), CODE.tiron[0].sets);
    win.showScreen('home'); win.openDay('tiron', HOY);
    const id = CODE.tiron[0].id;
    assert.equal(J(win, `currentDraft.sets['${id}']`).length, 5, 'el borrador vacío toma el plan nuevo');
    win.updateSet(id, 0, 'reps', '8');
    db.training_plan[0].sets = 2;
    win.showScreen('home'); await win.refreshCoachData(true); win.openDay('tiron', HOY);
    assert.equal(J(win, `currentDraft.sets['${id}']`).length, 5, 'con series cargadas se respeta');
  });
});

test('plan: un ejercicio que la app no conoce se muestra con su nombre', () => {
  const rows = rowsFor(['tiron']); rows[1].exercise_id = 'ejercicio-nuevo'; rows[1].display_name = null;
  return app({ training_plan: rows, exercises: [{ id: 'ejercicio-nuevo', name: 'Remo nuevo', muscle_group: 'Espalda' }] }, async win => {
    win.openDay('tiron', HOY);
    assert.match(text(win, 'rutina-pane'), /Remo nuevo/);
    assert.equal(win.document.querySelectorAll('#rutina-pane .exercise-card').length, rows.length);
  });
});

const meal = (id, date, slot, title, thaw_item, status) => ({ id, date, slot, title, thaw_item, status });
const foodDb = () => ({
  meal_plan: [meal('c', HOY, 'cena', 'Pescado', 'merluza', 'freezer'), meal('a', HOY, 'almuerzo', 'Pollo', 'pollo', 'comido'), meal('b', HOY, 'batido', 'Batido X', null, 'no_aplica'), meal('d', MAN, 'almuerzo', 'Guiso', 'carne', 'listo'), meal('z', '2026-12-18', 'cena', 'No va', 'x', 'freezer')],
  meals: [
    { id: 'm2', date: HOY, eaten_at: '2026-12-16T20:00:00Z', slot: 'merienda', description: 'Algo <b>a ojo</b>', kcal: 300, protein_g: 10, source: 'a_ojo', confidence: 'media' },
    { id: 'm1', date: HOY, eaten_at: '2026-12-16T16:30:00Z', slot: 'almuerzo', description: 'Plato de prueba', photo_path: USER_ID + '/foto.jpg', kcal: 700, protein_g: 50, source: 'foto', confidence: 'media' },
    { id: 'm0', date: '2026-12-15', eaten_at: '2026-12-15T16:30:00Z', slot: 'almuerzo', description: 'Ayer', kcal: 999, protein_g: 99 }],
  nutrition_days: [{ date: HOY, target_kcal: 2600, target_protein_g: 180, kcal_total: 1100, protein_total_g: 65, status: 'incompleto' }],
  coach_rules: [{ id: 1, area: 'general', rule: 'Regla G', position: 3, active: true }, { id: 2, area: 'nutricion', rule: 'Regla N2', position: 2, active: true }, { id: 3, area: 'nutricion', rule: 'Regla N1', position: 1, active: true }, { id: 4, area: 'entrenamiento', rule: 'Apagada', position: 1, active: false }]
});

test('Comidas: menú de hoy y mañana en orden, totales, comidas, foto y reglas', () => {
  const db = foodDb();
  return app(db, async win => {
    win.document.querySelector('.nav-btn[data-screen="meals"]').click(); await wait(30);
    const t = text(win, 'meals-body');
    assert.ok(t.indexOf('Batido X') < t.indexOf('Pollo') && t.indexOf('Pollo') < t.indexOf('Pescado') && t.indexOf('Pescado') < t.indexOf('Guiso'));
    assert.ok(!t.includes('No va') && !t.includes('Ayer'));
    assert.match(t, /1\.100 de 2\.600 kcal/); assert.match(t, /65 de 180 g/); assert.match(t, /Día incompleto/);
    assert.ok(t.indexOf('Plato de prueba') < t.indexOf('Algo <b>a ojo</b>'), 'orden por hora y texto escapado');
    assert.match(t, /300 kcal · 10 g de proteína · a ojo/);
    assert.equal(win.document.querySelectorAll('#meals-body .fd-pill').length, 2, 'solo cena y mañana tienen botón');
    assert.deepEqual(db.signed, [['meal-photos', USER_ID + '/foto.jpg', 3600]]);
    win.document.querySelector('[data-photo]').click(); await wait(20);
    assert.ok(win.document.getElementById('modal-photo').classList.contains('open'));
    win.showScreen('rules');
    const r = text(win, 'rules-body');
    assert.ok(r.indexOf('Nutrición') < r.indexOf('Regla N1') && r.indexOf('Regla N1') < r.indexOf('Regla N2') && r.indexOf('Regla N2') < r.indexOf('General'));
    assert.ok(!r.includes('Apagada') && !r.includes('Entrenamiento'));
    await wait(30);
  });
});

test('Comidas sin resumen del día: suma lo cargado y usa los objetivos por defecto', () => {
  const db = foodDb(); db.nutrition_days = [];
  return app(db, async win => {
    win.showScreen('meals'); await wait(30);
    assert.match(text(win, 'meals-body'), /1\.000 de 2\.500 kcal.*60 de 190 g/);
    win.__hfNow = '2026-12-19T18:00:00Z'; win.renderMeals();
    assert.match(text(win, 'meals-body'), /0 de 3\.000 kcal/);
  });
});

test('estado del menú: avanza, vuelve, aguanta toques rápidos y solo escribe status', () => {
  const db = foodDb(), st = id => db.meal_plan.find(r => r.id === id).status;
  return app(db, async win => {
    win.showScreen('meals'); await wait(30);
    const row = () => [...win.document.querySelectorAll('#meals-body .fd-row')].find(r => r.textContent.includes('Pescado'));
    row().querySelector('.fd-pill').click();
    assert.match(row().textContent, /Descongelando/, 'cambia al instante');
    await wait(30); assert.equal(st('c'), 'descongelando');
    row().querySelector('.fd-pill').click(); row().querySelector('.fd-pill').click();
    await wait(60); assert.equal(st('c'), 'cocinado');
    assert.equal(row().querySelector('.fd-pill').disabled, true);
    row().querySelector('.fd-undo').click(); await wait(30); assert.equal(st('c'), 'listo');
    await win.loadFood(); assert.match(row().textContent, /Listo/, 'al recargar se mantiene');
    // Toque guardado mientras bajaban datos viejos: queda el toque
    db.slowRead = 60; const old = win.loadFood(); await wait(5);
    win.stepMeal('c', -1); await wait(20); assert.equal(st('c'), 'descongelando');
    await old; db.slowRead = 0; assert.match(row().textContent, /Descongelando/);
    const writes = db.calls.filter(c => ['training_plan', 'meal_plan', 'meals', 'nutrition_days', 'dishes', 'coach_rules'].includes(c.table) && c.op !== 'select');
    assert.ok(writes.length && writes.every(c => c.table === 'meal_plan' && c.op === 'update' && Object.keys(c.payload).join() === 'status'));
  });
});

test('estado del menú: si falla vuelve atrás, y no pisa lo que cambió el coach', () => {
  const db = foodDb();
  return app(db, async win => {
    win.showScreen('meals'); await wait(30);
    const status = () => J(win, "food.plan.find(r => r.id === 'c').status");
    db.failUpdate = true; win.stepMeal('c', 1); assert.equal(status(), 'descongelando');
    await wait(30); assert.equal(status(), 'freezer');
    db.failUpdate = false; db.meal_plan[0].status = 'comido';
    win.stepMeal('c', 1); await wait(60);
    assert.equal(db.meal_plan[0].status, 'comido'); assert.equal(status(), 'comido');
    db.offline = true; await win.loadFood();
    assert.match(text(win, 'meals-body'), /No se pudo actualizar.*Pescado/);
  });
});

test('peso: tarjeta en Comidas con último valor y promedio; sin pesos, avisa dónde configurarlo', async () => {
  const db = foodDb();
  db.body_weight = [
    { measured_at: '2026-12-02T11:00:00Z', weight_kg: 80 }, { measured_at: '2026-12-05T11:00:00Z', weight_kg: 79 },
    { measured_at: '2026-12-12T11:00:00Z', weight_kg: 78.5 }, { measured_at: '2026-12-16T11:10:00Z', weight_kg: 78.1 }];
  await app(db, async win => {
    win.showScreen('meals'); await wait(30);
    const t = text(win, 'meals-body');
    assert.match(t, /Peso\s*78,1 kg/); assert.match(t, /Promedio 7 días: 78,3 kg · −0,7 kg vs la semana anterior/);
  });
  await app(foodDb(), async win => { win.showScreen('meals'); await wait(30); assert.match(text(win, 'meals-body'), /Todavía no llegó ningún peso/); });
});

test('peso: la llave del atajo se crea desde Ajustes, se muestra una vez y nunca se guarda', () => {
  const db = foodDb();
  return app(db, async win => {
    win.showScreen('settings');
    win.document.querySelector('#weight-key-card button').click(); await wait(20);
    assert.equal(win.document.getElementById('weight-key').value, 'hf_' + 'k'.repeat(43));
    assert.equal(JSON.stringify(db.calls.filter(c => c.table === 'fn:weight-ingest').map(c => c.payload)), '[{"accion":"nueva-llave"}]');
    const stored = Object.keys(win.localStorage).map(k => win.localStorage.getItem(k)).join(' ');
    assert.ok(!stored.includes('hf_kkkk'), 'la llave no queda en el teléfono');
  });
});

// ── Agenda del coach (training_schedule). Semana inventada: lunes 14 a domingo 20/12; hoy es miércoles 16. ──
const sch = (date, type_id, label = null, notes = null, variant = 'full') => ({ date, type_id, variant, label, notes, updated_at: 'x' });
const AGENDA = () => [
  sch('2026-12-14', 'piernas', 'Piernas de prueba'), sch('2026-12-15', 'padel', 'Pádel'),
  sch(HOY, 'tiron', 'Sesión <i>A</i>', 'Nota <b>de hoy</b>'), sch(MAN, 'mobility', 'Recuperar', 'Caminar'),
  sch('2026-12-18', 'rest', 'Descanso activo', 'Nada'), sch('2026-12-19', 'empuje', null, null, 'short'), sch('2026-12-20', 'piernas', 'Piernas corto', null, 'short')];
const names = win => [...win.document.querySelectorAll('#home-week .wk-name')].map(e => e.textContent);
const FIJA = ['Upper A', 'Pádel', 'Upper B', 'Lower', 'Motor', 'Upper C', 'Descanso'];

test('agenda: manda por fecha en Home, día, Log Training y Training; sin fila, la semana fija', () => {
  const db = { training_schedule: AGENDA() };
  return app(db, async win => {
    assert.deepEqual(names(win), ['Piernas de prueba', 'Pádel', 'Sesión <i>A</i>', 'Recuperar', 'Descanso activo', 'Upper B · versión corta', 'Piernas corto'], 'texto escapado y marca corta solo si el label no lo dice');
    assert.equal(win.scheduledTypeId(3), 'empuje', 'con número de día: semana fija');
    win.pickDay(HOY);
    assert.match(text(win, 'today-activities'), /Sesión <i>A<\/i>.*Nota <b>de hoy<\/b>/);
    win.showLogTrainingModal(); assert.equal(win.document.getElementById('log-type').value, 'tiron'); win.closeModal('modal-log-training');
    win.pickDay('2026-12-18'); assert.match(text(win, 'today-activities'), /Descanso activo\..*Nada/);
    win.showScreen('training');
    const wk = J(win, "buildWeekPlan().map(d => d.isFuture || d.isToday ? d.suggestions : d.planned.map(p => p.type_id))");
    assert.deepEqual(wk, [['piernas'], ['padel'], ['tiron'], ['mobility'], [], ['empuje'], ['piernas']], 'un tipo repetido en la semana no se pierde');
    win.showScreen('home'); win.eval("homeView = 'week'; viewDate = '2026-12-28'; renderHome()"); assert.deepEqual(names(win), FIJA);
    win.eval("viewDate = '2026-11-10'; renderHome()"); assert.deepEqual(names(win), FIJA);
    assert.ok(db.calls.filter(c => c.table === 'training_schedule').every(c => c.op === 'select'), 'solo lectura');
  });
});

test('agenda: "Cambiar" y lo registrado mandan sobre el nombre del coach', () => app({ training_schedule: AGENDA() }, async win => {
  win.setDayPlan(MAN, ['z2']); win.renderHome();
  assert.equal(names(win)[3], 'Motor');
  win.pickDay(MAN); assert.ok(!text(win, 'today-activities').includes('Caminar'), 'la nota era de la otra sesión');
  win.eval("homeView = 'week'");
  win.saveWorkouts([{ type_id: 'natacion', date: '2026-12-15', sets: {} }, { type_id: 'piernas', date: '2026-12-14', sets: {} }]); win.renderHome();
  assert.deepEqual(names(win).slice(0, 2), ['Piernas de prueba', 'Swimming']);
}));

test('agenda sin conexión: caché; caché rota o vacía, semana fija; respuesta vacía no borra; un cambio se ve al volver', async () => {
  let saved; const db = { training_schedule: AGENDA() };
  await app(db, async win => {
    saved = win.localStorage.getItem('hf_training_schedule');
    db.training_schedule[3] = sch(MAN, 'z2', 'Otra cosa');
    await win.refreshCoachData(true); assert.equal(names(win)[3], 'Otra cosa');
    win.confirm = () => true; win.eval("sb.auth.signOut = async () => ({})"); await win.logout();
    assert.equal(win.localStorage.getItem('hf_training_schedule'), null); assert.equal(win.scheduledTypeId(HOY), 'empuje');
  });
  await app({ offline: true }, async win => { assert.equal(names(win)[0], 'Piernas de prueba'); }, { hf_training_schedule: saved });
  await app({ training_schedule: [] }, async win => { assert.equal(names(win)[0], 'Piernas de prueba'); }, { hf_training_schedule: saved });
  for (const bad of [null, '{roto', '{"rows":[null,{"date":"2026-12-16","type_id":"desconocido"}]}']) await app({ offline: true }, async win => { assert.deepEqual(names(win), FIJA); }, bad ? { hf_training_schedule: bad } : {});
});
