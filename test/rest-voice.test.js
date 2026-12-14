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

function installFakes(win) {
  const spoken = [];
  let cancels = 0;
  const vibes = [];
  win.SpeechSynthesisUtterance = function SpeechSynthesisUtterance(text) {
    this.text = text;
    this.lang = '';
    this.volume = 1;
  };
  win.speechSynthesis = {
    speak(u) {
      const left = win.eval('restVoiceState ? (restVoiceState.end - Date.now()) / 1000 : null');
      spoken.push({ text: u.text, lang: u.lang, volume: u.volume, left });
    },
    cancel() { cancels += 1; }
  };
  win.navigator.vibrate = (pat) => { vibes.push(pat); return true; };
  let clock = 1_700_000_000_000;
  const jobs = [];
  let nextId = 1;
  const origNow = win.Date.now;
  const origSI = win.setInterval;
  const origCI = win.clearInterval;
  win.Date.now = () => clock;
  win.setInterval = (fn, ms) => {
    const id = nextId++;
    jobs.push({ id, fn, ms, acc: 0 });
    return id;
  };
  win.clearInterval = (id) => {
    const i = jobs.findIndex(j => j.id === id);
    if (i >= 0) jobs.splice(i, 1);
  };
  function advance(ms) {
    let left = ms;
    while (left > 0) {
      const d = Math.min(250, left);
      clock += d;
      left -= d;
      for (const job of jobs.slice()) {
        job.acc += d;
        while (job.acc >= job.ms) {
          job.acc -= job.ms;
          job.fn();
        }
      }
    }
  }
  return {
    spoken,
    vibes,
    cancels: () => cancels,
    now: () => clock,
    advance,
    restore() {
      win.Date.now = origNow;
      win.setInterval = origSI;
      win.clearInterval = origCI;
    }
  };
}

function cues(spoken) {
  return spoken.filter(s => String(s.text || '').trim());
}

test('avisos de voz en el descanso: 90 s, 45 s y cancelar al saltar', async () => {
  const dom = boot();
  const win = dom.window;
  await new Promise((resolve, reject) => {
    const start = Date.now();
    const t = setInterval(() => {
      try {
        if (win.eval('typeof restVoiceArm === "function" && typeof voiceCuesOn === "function"')) {
          clearInterval(t); resolve();
        } else if (Date.now() - start > 8000) {
          clearInterval(t); reject(new Error('la app no cargó'));
        }
      } catch (e) { /* el script todavía no terminó */ }
    }, 20);
  });
  const fake = installFakes(win);
  try {
    assert.equal(win.eval('voiceCuesOn()'), true, 'la voz arranca prendida');
    assert.equal(win.document.getElementById('app-version').textContent, '2026.12.14.4');

    win.document.dispatchEvent(new win.Event('pointerdown'));
    assert.equal(win.eval('restVoicePrimed'), true, 'el primer toque desbloquea speechSynthesis');
    assert.ok(fake.spoken.some(s => s.volume === 0 && s.lang === 'en-US'));

    fake.spoken.length = 0;
    const start90 = fake.now();
    win.restVoiceArm(90, start90 + 90000);
    assert.equal(cues(fake.spoken).length, 0, 'un descanso de 90 s no habla al arrancar');
    fake.advance(90000);
    const seq90 = cues(fake.spoken).map(s => s.text);
    assert.deepEqual(seq90, ['One minute', 'Thirty seconds', 'Ten seconds', 'Get ready']);
    const at = Object.fromEntries(cues(fake.spoken).map(s => [s.text, s.left]));
    assert.ok(at['One minute'] <= 60 && at['One minute'] > 58, 'One minute cerca de los 60 s');
    assert.ok(at['Thirty seconds'] <= 30 && at['Thirty seconds'] > 28);
    assert.ok(at['Ten seconds'] <= 10 && at['Ten seconds'] > 8);
    assert.ok(at['Get ready'] <= 3 && at['Get ready'] > 1.5, 'Get ready cerca de los 3 s');
    assert.ok(cues(fake.spoken).every(s => s.lang === 'en-US'));
    assert.equal(fake.vibes.length, 4, 'vibra una vez por aviso');
    assert.ok(fake.vibes.every(p => Array.isArray(p) && p.length));

    fake.spoken.length = 0;
    fake.vibes.length = 0;
    const start45 = fake.now();
    win.restVoiceArm(45, start45 + 45000);
    fake.advance(45000);
    assert.deepEqual(cues(fake.spoken).map(s => s.text), ['Thirty seconds', 'Ten seconds', 'Get ready']);
    assert.ok(!cues(fake.spoken).some(s => s.text === 'One minute'), 'un descanso de 45 s no dice One minute');

    fake.spoken.length = 0;
    const startSkip = fake.now();
    win.restVoiceArm(90, startSkip + 90000);
    fake.advance(30000);
    assert.deepEqual(cues(fake.spoken).map(s => s.text), ['One minute']);
    const cancels = fake.cancels();
    win.eval(`
      currentDayTypeId = 'free';
      currentDayDate = '2026-12-14';
      currentDraft = { type_id: 'free', date: '2026-12-14', sets: {}, exercise_order: [] };
      sessSave({ start: Date.now(), phase: 'work', restEnd: Date.now() + 60000, restTotal: 90, beep10: false });
    `);
    win.sessSkipRest();
    assert.ok(fake.cancels() > cancels, 'saltar el descanso cancela la voz');
    const n = fake.spoken.length;
    fake.advance(70000);
    assert.equal(fake.spoken.length, n, 'después de saltar no hay más avisos');
    assert.equal(win.eval('restVoiceState'), null);

    win.localStorage.setItem('hf_voice_cues', '0');
    assert.equal(win.eval('voiceCuesOn()'), false);
    fake.spoken.length = 0;
    const startOff = fake.now();
    win.restVoiceArm(90, startOff + 90000);
    fake.advance(90000);
    assert.equal(cues(fake.spoken).length, 0, 'con la voz apagada no habla');
    assert.equal(win.localStorage.getItem('hf_voice_cues'), '0');
  } finally {
    fake.restore();
    win.close();
  }
});
