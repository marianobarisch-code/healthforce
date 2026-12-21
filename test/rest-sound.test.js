const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

function loadHtml() {
  let html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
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
  return html;
}

function boot() {
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', () => {});
  const dom = new JSDOM(loadHtml(), {
    url: 'http://127.0.0.1:8080/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.supabase = {
        createClient() {
          const empty = () => ({ data: [], error: null });
          const builder = () => {
            const b = {
              select: () => b, insert: () => b, upsert: () => b, update: () => b, delete: () => b,
              eq: () => b, in: () => b, order: () => b, limit: () => b,
              maybeSingle: async () => ({ data: null, error: null }),
              single: async () => ({ data: null, error: null }),
              then: (res, rej) => Promise.resolve(empty()).then(res, rej)
            };
            return b;
          };
          return {
            from: builder,
            auth: {
              getSession: async () => ({ data: { session: null }, error: null }),
              onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
            },
            functions: { invoke: async () => ({ data: {}, error: null }) }
          };
        }
      };
      window.scrollTo = () => {};
      window.fetch = async () => ({ ok: false, text: async () => '' });
    }
  });
  return dom;
}

async function loaded(win) {
  await new Promise((resolve, reject) => {
    const start = Date.now();
    const t = setInterval(() => {
      try {
        if (win.eval('typeof restCueArm === "function" && typeof restPushSync === "function"')) { clearInterval(t); resolve(); }
        else if (Date.now() - start > 8000) { clearInterval(t); reject(new Error('la app no cargó')); }
      } catch (e) { /* todavía cargando */ }
    }, 20);
  });
}

// Reloj falso: Date.now y setInterval avanzan a mano. jump() simula la pantalla bloqueada (no corre nada).
function fakeClock(win) {
  let clock = 1_700_000_000_000; const jobs = []; let nextId = 1;
  const orig = { now: win.Date.now, si: win.setInterval, ci: win.clearInterval };
  win.Date.now = () => clock;
  win.setInterval = (fn, ms) => { const id = nextId++; jobs.push({ id, fn, ms, acc: 0 }); return id; };
  win.clearInterval = id => { const i = jobs.findIndex(j => j.id === id); if (i >= 0) jobs.splice(i, 1); };
  return {
    now: () => clock,
    jump(ms) { clock += ms; },
    advance(ms) {
      let left = ms;
      while (left > 0) {
        const d = Math.min(250, left); clock += d; left -= d;
        for (const job of jobs.slice()) { job.acc += d; while (job.acc >= job.ms) { job.acc -= job.ms; job.fn(); } }
      }
    },
    restore() { win.Date.now = orig.now; win.setInterval = orig.si; win.clearInterval = orig.ci; }
  };
}
function recordSounds(win) {
  const plays = [];
  win.restSoundPlay = name => plays.push({ name, left: win.eval('restCueState ? (restCueState.end - Date.now()) / 1000 : null') });
  return plays;
}
async function withApp(fn) {
  const dom = boot(); const win = dom.window;
  await loaded(win);
  const clock = fakeClock(win);
  try { await fn(win, clock); } finally { clock.restore(); win.close(); }
}

test('versión', () => withApp(async win => {
  assert.equal(win.document.getElementById('app-version').textContent, '2026.12.21.3');
}));

test('descanso de 90": pre-aviso a los 10", 3-2-1 y tono final, una sola vez cada uno', () => withApp(async (win, clock) => {
  const plays = recordSounds(win);
  win.restCueArm(90, clock.now() + 90000);
  clock.advance(75000);
  assert.equal(plays.length, 0, 'nada antes de los 10"');
  clock.advance(20000);
  assert.deepEqual(plays.map(p => p.name), ['warn', 'tick', 'tick', 'tick', 'go']);
  const [warn, t3, t2, t1, go] = plays.map(p => p.left);
  assert.ok(warn <= 10 && warn > 9.5, 'pre-aviso a los 10"');
  assert.ok(t3 <= 3 && t3 > 2.5 && t2 <= 2 && t2 > 1.5 && t1 <= 1 && t1 > 0.5);
  assert.ok(go <= 0 && go > -0.5, 'final en 0:00');
  assert.equal(win.eval('restCueState'), null, 'terminado');
}));

test('descanso corto sin pre-aviso; volver tarde de la pantalla bloqueada no suena a destiempo', () => withApp(async (win, clock) => {
  const plays = recordSounds(win);
  win.restCueArm(8, clock.now() + 8000);
  clock.advance(9000);
  assert.deepEqual(plays.map(p => p.name), ['tick', 'tick', 'tick', 'go']);

  plays.length = 0;
  win.restCueArm(90, clock.now() + 90000);
  clock.advance(30000);
  clock.jump(5000 + 60000); // bloqueado hasta 5" después del final
  clock.advance(250);
  assert.deepEqual(plays.map(p => p.name), ['go'], 'menos de 20" tarde: suena el final');

  plays.length = 0;
  win.restCueArm(90, clock.now() + 90000);
  clock.jump(90000 + 60000); // volvió 1' después
  clock.advance(500);
  assert.equal(plays.length, 0, 'tarde: ya avisó la notificación');
  assert.equal(win.eval('restCueState'), null);
}));

test('pausa, +30" y saltear el descanso', () => withApp(async (win, clock) => {
  const plays = recordSounds(win);
  win.eval(`currentDayTypeId = 'free'; currentDayDate = '2026-12-14';
    currentDraft = { type_id: 'free', date: '2026-12-14', sets: {}, exercise_order: [] };
    sessSave({ start: Date.now(), phase: 'work', restEnd: Date.now() + 15000, restTotal: 90, skipped: [] });
    restCueFollow(sessState());`);
  win.sessTogglePause();
  clock.advance(30000);
  assert.equal(plays.length, 0, 'en pausa no suena');
  win.sessTogglePause();
  win.sessAddRest(30); // quedaban 15": ahora 45"
  clock.advance(30000);
  assert.equal(plays.length, 0, 'sin pitidos antes de los 10" del nuevo final');
  clock.advance(6000);
  assert.deepEqual(plays.map(p => p.name), ['warn']);
  win.sessSkipRest();
  clock.advance(30000);
  assert.equal(plays.length, 1, 'salteado: no suena más');
}));

test('sonido apagado: no reproduce; prendido: usa el <audio> con el WAV', () => withApp(async (win, clock) => {
  const played = []; let wavSize = 0;
  win.URL.createObjectURL = blob => { wavSize = blob.size; return 'blob:x'; };
  win.Audio = function () { this.play = () => { played.push(this.muted); return Promise.resolve(); }; this.pause = () => {}; };
  win.eval('restAudio = {}');
  win.restSoundPlay('go');
  assert.deepEqual(played, [false], 'suena con volumen');
  const n = [[1046, 170, 50], [1318, 170, 50], [1568, 560, 0]].reduce((a, [, ms, g]) => a + Math.round(22050 * ms / 1000) + Math.round(22050 * g / 1000), 0);
  assert.equal(wavSize, 44 + n * 2, 'WAV con encabezado y datos');
  win.localStorage.setItem('hf_rest_sound', '0');
  win.restSoundPlay('go');
  assert.equal(played.length, 1, 'apagado: nada');
}));

test('descanso real por ejercicio (rest_seconds, texto o 2\')', () => withApp(async win => {
  const r = m => win.restSecondsOf(m);
  assert.equal(r({ rest_seconds: 150, rest: "2,5-3'" }), 150);
  assert.equal(r({ rest_seconds: 180 }), 180);
  assert.equal(r({ rest: "2,5-3'" }), 150);
  assert.equal(r({ rest: "1,5' entre rondas" }), 90);
  assert.equal(r({ rest: '90"' }), 90);
  assert.equal(r({ rest: '45 seg' }), 45);
  assert.equal(r({ rest: "3'" }), 180);
  assert.equal(r({}), 120);
  const plan = win.buildCoachPlan([
    { type_id: 'zz', version: 1, position: 1, exercise_id: 'a', sets: 3, rest: "2,5-3'", rest_seconds: 150, ss_group: null, active: true },
    { type_id: 'zz', version: 1, position: 2, exercise_id: 'b', sets: 3, rest: null, rest_seconds: null, ss_group: null, active: true }
  ], '2026-12-21');
  assert.equal(plan.zz[0].rest_seconds, 150);
  assert.equal(plan.zz[1].rest_seconds, null);
  win.eval(`sessMeta = id => ({ a: { rest_seconds: 90 }, b: { rest: "2'" } })[id] || {};`);
  assert.equal(win.sessRestFor({ ids: ['a', 'b'], ss: true }), 120, 'superserie: el más largo');
  assert.equal(win.sessRestFor({ ids: ['a'] }), 90);
}));

test('aviso con pantalla bloqueada: programa, reprograma, cancela y no avisa dos veces', () => withApp(async (win, clock) => {
  recordSounds(win);
  const calls = [];
  Object.defineProperty(win.navigator, 'serviceWorker', { value: {}, configurable: true });
  win.PushManager = function () {};
  win.Notification = { permission: 'granted' };
  win.__calls = calls;
  win.eval(`currentSession = { user: { id: 'u-test' } }; currentDraft = { sets: {}, exercise_order: [] };
    sb.functions.invoke = async (name, { body }) => { window.__calls.push([name, body]); return { data: { ok: true }, error: null }; };`);
  const flush = () => new Promise(r => setTimeout(r, 5));
  assert.equal(win.eval('restPushOn()'), false, 'apagado hasta que lo activás');
  win.localStorage.setItem('hf_push_rest', '1');
  const st = { phase: 'work', restEnd: clock.now() + 90000, skipped: [] };
  win.restPushSync(st); await flush();
  assert.deepEqual(calls.map(c => c[1].accion), ['programar']);
  assert.equal(calls[0][0], 'rest-alarm');
  assert.equal(calls[0][1].fire_at, st.restEnd);
  win.restPushSync({ ...st, pausedAt: clock.now() }); await flush();
  win.restPushCancel(); await flush();
  assert.deepEqual(calls.map(c => c[1].accion), ['programar', 'cancelar'], 'en pausa cancela, y una sola vez');

  calls.length = 0;
  win.restPushSync({ ...st, restEnd: clock.now() + 6000 });
  win.restCueArm(6, clock.now() + 6000);
  clock.advance(3000); await flush();
  assert.deepEqual(calls.map(c => c[1].accion), ['programar']);
  clock.advance(1250); await flush();
  assert.deepEqual(calls.map(c => c[1].accion), ['programar', 'cancelar'], 'app a la vista: cancela a 2" del final');
}));
