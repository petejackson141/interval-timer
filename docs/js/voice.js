// "My voice": record your own countdown and call-outs, guided phrase by phrase.
// Clips are kept in IndexedDB (audio is too big for localStorage) and played
// back through Web Audio so they can fire on time and follow the volume sliders.
// Each clip is trimmed of leading/trailing silence and levelled when recorded.
(function (g) {
  'use strict';
  var IT = (g.IT = g.IT || {});
  var ui = IT.ui, A = IT.audio;

  // What to record. `key` is what the player asks for; `label` is what to say.
  var PHRASES = [
    { key: 'n3', label: 'Three', hint: 'Say the number the way you want to hear it. Short and clear.' },
    { key: 'n2', label: 'Two', hint: 'Same style as “Three”, so the countdown sounds even.' },
    { key: 'n1', label: 'One', hint: 'Same style again. Keep it short.' },
    { key: 'half', label: 'Half way there', hint: 'Say it with some energy. It plays halfway through a Work interval.' },
    { key: 'getready', label: 'Get ready', hint: 'Plays when a Get ready section starts, if “Say section names” is on.' },
    { key: 'work', label: 'Work', hint: 'Plays when a Work section starts. Make it punchy.' },
    { key: 'rest', label: 'Rest', hint: 'Plays when a Rest section starts. Nice and relaxed.' },
    { key: 'reset', label: 'Round rest', hint: 'Plays when a Round rest starts.' },
    { key: 'finish', label: 'Workout complete', hint: 'Plays when the whole workout is done.' }
  ];

  var clips = {};  // key -> { key, ab, mime, start, dur, norm }
  var bufs = {};   // key -> decoded AudioBuffer

  // ----- IndexedDB (falls back to memory only if unavailable) -----
  function db() {
    return new Promise(function (resolve, reject) {
      try {
        var r = g.indexedDB.open('intervaltimer-voice', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('clips', { keyPath: 'key' }); };
        r.onsuccess = function () { resolve(r.result); };
        r.onerror = function () { reject(r.error); };
      } catch (e) { reject(e); }
    });
  }
  function tx(mode, fn) {
    return db().then(function (d) {
      return new Promise(function (resolve, reject) {
        var t = d.transaction('clips', mode);
        var req = fn(t.objectStore('clips'));
        t.oncomplete = function () { resolve(req ? req.result : undefined); };
        t.onerror = function () { reject(t.error); };
        t.onabort = function () { reject(t.error); };
      });
    });
  }
  function load() {
    return tx('readonly', function (st) { return st.getAll(); }).then(function (rows) {
      (rows || []).forEach(function (r) { clips[r.key] = r; });
      Object.keys(clips).forEach(sendToIos); // iPhone app: give iOS the recordings now, so they play when locked
    }).catch(function () { /* no saved voice */ });
  }

  // ----- decoding and playback -----
  function decodeRaw(ab) {
    var ctx = A.context();
    return new Promise(function (resolve, reject) {
      if (!ctx) { reject(new Error('no audio')); return; }
      try { ctx.decodeAudioData(ab.slice(0), resolve, reject); } catch (e) { reject(e); }
    });
  }
  function decode(key) {
    if (bufs[key]) return Promise.resolve(bufs[key]);
    var c = clips[key];
    if (!c) return Promise.resolve(null);
    return decodeRaw(c.ab).then(function (b) { bufs[key] = b; return b; }, function () { return null; });
  }
  function prepare() {
    Object.keys(clips).forEach(decode);
    Object.keys(clips).forEach(sendToIos);
    prepareBuiltin(builtinKind(active()));
  }

  // ----- iPhone app: "My voice" played by iOS itself -----
  // The web app's own audio stops when the phone locks, so on iPhone each recording is
  // trimmed and levelled here, packed as a small WAV file and handed to the native plugin
  // (WorkoutPlugin.swift), which plays it. nativeHave[key] remembers which version iOS holds.
  var nativeHave = {};
  function toBase64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return g.btoa(s);
  }
  // 16-bit mono WAV of the trimmed part of the recording, with the levelling (norm) already
  // applied and clipped at full scale, so iOS only needs to apply the volume (0 to 1).
  function bakeWav(buf, c) {
    var sr = buf.sampleRate, d = buf.getChannelData(0);
    var from = Math.max(0, Math.floor(c.start * sr));
    var to = Math.min(d.length, Math.ceil((c.start + c.dur) * sr));
    var n = Math.max(0, to - from);
    var out = new Uint8Array(44 + n * 2), v = new DataView(out.buffer);
    function str(o, t) { for (var i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); }
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, n * 2, true);
    for (var i = 0; i < n; i++) {
      var x = Math.max(-1, Math.min(1, d[from + i] * c.norm));
      v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
    }
    return out;
  }
  function sendToIos(key) {
    var c = clips[key];
    if (!(IT.native && IT.native.ios) || !c || nativeHave[key] === c.updated) return Promise.resolve();
    return decode(key).then(function (b) {
      if (!b) return;
      return IT.native.loadClip(key, toBase64(bakeWav(b, c))).then(function () { nativeHave[key] = c.updated; });
    }).catch(function () { /* the web audio path still works while the app is open */ });
  }

  function playBuffer(buf, c, volume) {
    var ctx = A.context();
    if (!ctx || !buf) return;
    var src = ctx.createBufferSource();
    var gn = ctx.createGain();
    src.buffer = buf;
    gn.gain.value = Math.max(0.0001, volume * c.norm);
    src.connect(gn);
    gn.connect(ctx.destination);
    src.start(0, c.start, c.dur);
  }

  // Returns true if there is a recording for this phrase (it then plays).
  function play(key, volume) {
    var c = clips[key];
    if (c && IT.native && IT.native.ios && nativeHave[key] === c.updated) {
      IT.native.playClip('mine/' + key, Math.min(1, volume)).catch(function () { delete nativeHave[key]; });
      return true;
    }
    if (c && IT.native && IT.native.ios) sendToIos(key); // not handed over yet: use web audio this time
    if (!c || !A.context()) return false;
    if (bufs[key]) playBuffer(bufs[key], c, volume);
    else decode(key).then(function (b) { playBuffer(b, c, volume); });
    return true;
  }

  // ----- built-in voices: Female, Male and the four personalities -----
  // Each one is a folder of nine clips in voices/ (e.g. voices/drill/n3.mp3).
  // Personality voices made in ElevenLabs (Starter plan, commercial licence), 23.11.2026.
  // `male` is only used if the clips can't load and the phone's own speech fills in.
  var BUILTIN = {
    female: { label: 'Female', male: false },
    male:   { label: 'Male', male: true },
    drill:  { label: 'Drill Sergeant', male: true },
    hype:   { label: 'Hype Coach', male: false },
    calm:   { label: 'Calm Instructor', male: false },
    cheeky: { label: 'Cheeky Coach', male: true }
  };
  // The folder to play for a voice setting. "My voice" falls back to Female.
  function builtinKind(voiceType) { return BUILTIN[voiceType] ? voiceType : 'female'; }

  // Free version (no Pro): only Female and Male. If Pro ends while a Pro voice
  // (a personality or My voice) is chosen, the choice is kept for when Pro comes
  // back, but Female plays in the meantime.
  var FREE_VOICES = ['female', 'male'];
  function isFree(voiceType) { return FREE_VOICES.indexOf(voiceType) >= 0; }
  function active() {
    var vt = IT.store.settings().voiceType;
    return (IT.pro && !IT.pro.has() && !isFree(vt)) ? 'female' : vt;
  }

  // Small pre-made audio clips (voices/female/*.mp3, voices/male/*.mp3) played through
  // Web Audio. Unlike the phone's own text-to-speech, playing them as ordinary sound
  // does not lower (duck) music from other apps on iPhone.
  var builtin = { bufs: {}, loading: {}, failed: false };

  function loadBuiltin(kind, key) {
    var id = kind + '/' + key;
    if (builtin.bufs[id]) return Promise.resolve(builtin.bufs[id]);
    if (builtin.loading[id]) return builtin.loading[id];
    var pr = g.fetch('voices/' + id + '.mp3').then(function (r) {
      // Files bundled inside the iPhone app answer with status 0 instead of 200, so 0 counts as OK.
      if (!r.ok && r.status !== 0) throw new Error('missing');
      return r.arrayBuffer();
    }).then(decodeRaw).then(function (b) {
      builtin.bufs[id] = b;
      return b;
    }).catch(function () {
      builtin.failed = true;
      return null;
    }).then(function (b) {
      delete builtin.loading[id];
      return b;
    });
    builtin.loading[id] = pr;
    return pr;
  }
  function prepareBuiltin(kind) {
    if (IT.native && IT.native.ios) return; // iPhone app: iOS plays the clips itself, nothing to preload
    builtin.failed = false; // try again on every start
    PHRASES.forEach(function (p) { loadBuiltin(kind, p.key); });
  }
  function playPlain(buf, volume) {
    var ctx = A.context();
    if (!ctx || !buf) return;
    var src = ctx.createBufferSource();
    var gn = ctx.createGain();
    src.buffer = buf;
    gn.gain.value = Math.max(0.0001, volume);
    src.connect(gn);
    gn.connect(ctx.destination);
    src.start(0);
  }
  // True if the clip is playing or will play as soon as it has loaded. If it can't
  // be loaded at all, onFail runs (the caller then falls back to phone speech).
  function playBuiltin(kind, key, volume, onFail) {
    // iPhone app: iOS plays the clip itself (ignores the silent switch, mixes with music,
    // works with the screen locked). If that fails, the phone's own speech fills in.
    if (IT.native && IT.native.ios) {
      IT.native.playClip('voices/' + kind + '/' + key, volume).catch(function () { if (onFail) onFail(); });
      return true;
    }
    if (!A.context()) return false;
    var b = builtin.bufs[kind + '/' + key];
    if (b) { playPlain(b, volume); return true; }
    if (builtin.failed) return false;
    loadBuiltin(kind, key).then(function (buf) {
      if (buf) playPlain(buf, volume);
      else if (onFail) onFail();
    });
    return true;
  }

  function has(key) { return !!clips[key]; }
  function status() {
    var have = PHRASES.filter(function (p) { return clips[p.key]; }).length;
    return { have: have, total: PHRASES.length };
  }
  function clearAll() {
    clips = {}; bufs = {}; nativeHave = {};
    return tx('readwrite', function (st) { return st.clear(); }).catch(function () {});
  }

  // Find where the voice actually is, trim the silence, and work out how much to
  // lift it so quiet and loud recordings end up at a similar level.
  function analyze(buf) {
    var d = buf.getChannelData(0), sr = buf.sampleRate, peak = 0, i, j;
    for (i = 0; i < d.length; i++) { var a = Math.abs(d[i]); if (a > peak) peak = a; }
    if (peak < 0.01) return null;
    var thr = Math.max(0.015, peak * 0.1);
    var win = Math.max(1, Math.round(sr * 0.01));
    var first = -1, last = -1;
    for (i = 0; i + win <= d.length; i += win) {
      var m = 0;
      for (j = 0; j < win; j++) { var v = Math.abs(d[i + j]); if (v > m) m = v; }
      if (m >= thr) { if (first < 0) first = i; last = i + win; }
    }
    if (first < 0) return null;
    var start = Math.max(0, first / sr - 0.06);
    var end = Math.min(buf.duration, last / sr + 0.15);
    return { start: start, dur: Math.max(0.1, end - start), norm: Math.min(6, 0.9 / peak) };
  }

  // ----- recorder -----
  var R = { open: false, i: 0, state: 'idle', stream: null, rec: null, chunks: [], mime: '', timer: null, temp: null };

  function canRecord() {
    return !!(g.navigator.mediaDevices && g.navigator.mediaDevices.getUserMedia && g.MediaRecorder);
  }
  function pickMime() {
    var types = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'];
    for (var i = 0; i < types.length; i++) {
      if (g.MediaRecorder.isTypeSupported && g.MediaRecorder.isTypeSupported(types[i])) return types[i];
    }
    return '';
  }
  function readBlob(blob) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(fr.error); };
      fr.readAsArrayBuffer(blob);
    });
  }
  function stopStream() {
    if (R.stream) {
      R.stream.getTracks().forEach(function (t) { t.stop(); });
      R.stream = null;
      A.noteMicUsed(); // the mic was used this session; rebuild the AudioContext next play
    }
    A.applySession();
  }

  function startRec() {
    if (R.state === 'recording') return;
    A.context(); // created inside this tap so the clip can be decoded afterwards
    g.navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      R.stream = stream;
      R.chunks = [];
      var mime = pickMime();
      var rec = mime ? new g.MediaRecorder(stream, { mimeType: mime }) : new g.MediaRecorder(stream);
      R.rec = rec;
      R.mime = rec.mimeType || mime || 'audio/mp4';
      rec.ondataavailable = function (e) { if (e.data && e.data.size) R.chunks.push(e.data); };
      rec.onstop = onStopped;
      rec.start();
      R.state = 'recording';
      R.temp = null;
      render();
      R.timer = setTimeout(stopRec, 4500); // phrases are short; don't record forever
    }).catch(function () {
      ui.toast('Microphone blocked. Allow it for this app, then try again.');
    });
  }
  function stopRec() {
    clearTimeout(R.timer);
    if (R.rec && R.rec.state === 'recording') R.rec.stop();
  }
  function onStopped() {
    clearTimeout(R.timer);
    stopStream();
    if (!R.open) return;
    var blob = new g.Blob(R.chunks, { type: R.mime });
    readBlob(blob).then(function (ab) {
      return decodeRaw(ab).then(function (buf) {
        var an = analyze(buf);
        if (!an) {
          R.state = 'idle';
          ui.toast('Couldn’t hear anything. Check the microphone and try again.');
          render();
          return;
        }
        R.temp = { ab: ab, mime: R.mime, start: an.start, dur: an.dur, norm: an.norm, buf: buf };
        R.state = 'review';
        render();
      });
    }).catch(function () {
      R.state = 'idle';
      ui.toast('That recording couldn’t be read. Try again.');
      render();
    });
  }

  function keep() {
    if (!R.temp) return;
    var key = PHRASES[R.i].key;
    var t = R.temp;
    var rec = { key: key, ab: t.ab, mime: t.mime, start: t.start, dur: t.dur, norm: t.norm, updated: Date.now() };
    clips[key] = rec;
    bufs[key] = t.buf;
    R.temp = null;
    sendToIos(key);
    tx('readwrite', function (st) { return st.put(rec); }).catch(function () {
      ui.toast('Couldn’t save the recording. It will work until you close the app.');
    });
    next();
  }
  function next() {
    R.state = 'idle';
    R.temp = null;
    if (R.i >= PHRASES.length - 1) { R.i = PHRASES.length - 1; render(true); return; }
    R.i++;
    render();
  }
  function goto(i) {
    if (R.state === 'recording') return;
    R.i = Math.max(0, Math.min(PHRASES.length - 1, i));
    R.state = 'idle';
    R.temp = null;
    render();
  }

  function onClose() {
    R.open = false;
    clearTimeout(R.timer);
    if (R.rec && R.rec.state === 'recording') { R.rec.onstop = null; try { R.rec.stop(); } catch (e) { /* ignore */ } }
    stopStream();
    R.state = 'idle';
    if (!IT.player.isRunning()) A.suspend();
  }

  function chips() {
    return '<div class="chips" role="group" aria-label="Phrases">' + PHRASES.map(function (p, i) {
      return '<button type="button" class="chip' + (clips[p.key] ? ' done' : '') + (i === R.i ? ' cur' : '') + '" data-act="v-goto" data-i="' + i + '">' + ui.esc(p.label) + '</button>';
    }).join('') + '</div>';
  }

  function render(finished) {
    if (!R.open) return;
    var st = status();
    var p = PHRASES[R.i];
    var body;
    if (finished) {
      body =
        '<div class="rec-card"><div class="rec-say">' + (st.have === st.total ? 'All recorded' : st.have + ' of ' + st.total + ' recorded') + '</div>' +
        '<p class="note">' + (st.have === st.total ? 'Your voice is ready. Pick “My voice” in Settings and use the test button to hear it.' : 'Anything you skipped uses the female voice. Tap a phrase above to record it.') + '</p></div>';
    } else if (R.state === 'recording') {
      body =
        '<div class="rec-card"><div class="rec-step">Phrase ' + (R.i + 1) + ' of ' + PHRASES.length + '</div>' +
        '<div class="rec-say">“' + ui.esc(p.label) + '”</div>' +
        '<button class="recbtn live" data-act="v-stop" aria-label="Stop recording"><span class="sq"></span></button>' +
        '<p class="note">Recording. Say it now, then tap stop.</p></div>';
    } else if (R.state === 'review') {
      body =
        '<div class="rec-card"><div class="rec-step">Phrase ' + (R.i + 1) + ' of ' + PHRASES.length + '</div>' +
        '<div class="rec-say">“' + ui.esc(p.label) + '”</div>' +
        '<div class="rec-actions">' +
          '<button class="btn ghost" data-act="v-play">Play back</button>' +
          '<button class="btn ghost" data-act="v-rec">Re-record</button></div>' +
        '<button class="btn wide" data-act="v-keep">' + (R.i >= PHRASES.length - 1 ? 'Keep' : 'Keep and next') + '</button></div>';
    } else {
      body =
        '<div class="rec-card"><div class="rec-step">Phrase ' + (R.i + 1) + ' of ' + PHRASES.length + '</div>' +
        '<div class="rec-say">“' + ui.esc(p.label) + '”</div>' +
        '<button class="recbtn" data-act="v-rec" aria-label="Start recording"><span class="dot"></span></button>' +
        '<p class="note">' + ui.esc(p.hint) + ' Tap the red button, say the phrase, then tap stop.</p>' +
        (clips[p.key] ? '<div class="rec-actions"><button class="btn ghost" data-act="v-playsaved">Play saved</button>' +
          '<button class="btn ghost" data-act="v-skip">' + (R.i >= PHRASES.length - 1 ? 'Finish' : 'Next') + '</button></div>'
          : '<div class="rec-actions"><button class="btn ghost wide" data-act="v-skip">' + (R.i >= PHRASES.length - 1 ? 'Skip and finish' : 'Skip this one') + '</button></div>') +
        '</div>';
    }
    ui.sheet(
      '<h2 class="sheet-title">Record your voice</h2>' + chips() + body +
      '<button class="btn ghost wide" data-act="v-done">Done</button>',
      { sticky: true }
    );
    ui.setCloseHook(onClose);
  }

  function open(startAtMissing) {
    if (!canRecord()) {
      ui.toast('This browser can’t record audio.');
      return;
    }
    R.open = true;
    R.state = 'idle';
    R.temp = null;
    var first = 0;
    for (var i = 0; i < PHRASES.length; i++) { if (!clips[PHRASES[i].key]) { first = i; break; } }
    R.i = startAtMissing === false ? 0 : first;
    render();
  }

  // ----- actions -----
  var on = ui.on;
  on('v-open', function () { open(); });
  on('v-rec', function () { startRec(); });
  on('v-stop', function () { stopRec(); });
  on('v-play', function () {
    if (!R.temp) return;
    A.unlock();
    playBuffer(R.temp.buf, R.temp, 0.9);
  });
  on('v-playsaved', function () {
    A.unlock();
    play(PHRASES[R.i].key, 0.9);
  });
  on('v-keep', keep);
  on('v-skip', next);
  on('v-goto', function (el) { goto(parseInt(el.getAttribute('data-i'), 10)); });
  on('v-done', function () {
    ui.closeOverlay();
    if (IT.openSettings) IT.openSettings();
  });
  on('v-clear', function () {
    ui.confirmDialog({ title: 'Delete your recordings?', body: 'Your voice will be removed from this phone.', ok: 'Delete', danger: true })
      .then(function (yes) {
        if (!yes) { if (IT.openSettings) IT.openSettings(); return; }
        clearAll().then(function () { if (IT.openSettings) IT.openSettings(); ui.toast('Recordings deleted'); });
      });
  });

  IT.voice = { PHRASES: PHRASES, BUILTIN: BUILTIN, builtinKind: builtinKind, isFree: isFree, active: active, load: load, prepare: prepare, play: play, playBuiltin: playBuiltin, builtinFailed: function () { return builtin.failed; }, has: has, status: status, open: open, clearAll: clearAll };
  load();
})(self);
