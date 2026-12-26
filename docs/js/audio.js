// Sound cues and the spoken 3-2-1 countdown.
// iOS only allows audio after a tap, so unlock() is called from the Start /
// Resume / Test buttons.
// "Keep music playing" (on by default) asks Safari for an "ambient" audio
// session, so the beeps and voice mix in over whatever music is playing instead
// of stopping it. The trade-off is that the phone's silent switch mutes them.
// With it off, a "playback" session plus a silent looping clip lets the sounds
// through the silent switch, but pauses other apps' music.
(function (g) {
  'use strict';
  var IT = (g.IT = g.IT || {});

  var ctx = null;
  var silentEl = null;

  // In the Android app the beeps and voice always mix over other apps' music
  // (Web Audio there doesn't take the phone's audio focus). The silent looping
  // clip used when this is off is an iPhone trick for the silent switch; on
  // Android it takes audio focus, dims Spotify and never gives it back. So in
  // the Android app the setting is ignored and mixing is always on.
  function mixing() {
    if (IT.native && IT.native.available) return true;
    if (nativeIos()) return true;
    return IT.store.settings().mix;
  }

  // True only inside the iPhone app (Capacitor on iOS), not in Safari or on Android.
  // There the sound setup is done by the app itself (ios/App/App/AppDelegate.swift:
  // play through the silent switch and mix with other apps' music), so the web code
  // must leave the audio session alone or it overrides that setup.
  function nativeIos() {
    try {
      var C = g.Capacitor;
      return !!(C && C.isNativePlatform && C.isNativePlatform() && C.getPlatform && C.getPlatform() === 'ios');
    } catch (e) { return false; }
  }

  // True only if the phone's browser actually implements the audio-session API
  // that "Keep music playing" depends on. Where it's missing, asking for
  // "ambient" does nothing, and sound behaves like "playback" regardless of the
  // setting — so the UI should say so rather than imply a toggle that can't work.
  function sessionSupported() {
    try { return !!(g.navigator.audioSession && 'type' in g.navigator.audioSession); } catch (e) { return false; }
  }

  // Choose the audio session. Called only at safe checkpoints (Start / Resume /
  // Test, and when the context is rebuilt below) — NOT on every beep. Setting
  // navigator.audioSession.type asks iOS to renegotiate with whatever else is
  // playing, which is not free; calling it on every single countdown tick was
  // making the UI stutter and, worse, kept re-triggering that renegotiation,
  // which is the likely reason music got interrupted and never came back.
  function applySession() {
    if (nativeIos()) {
      try { if (silentEl) silentEl.pause(); } catch (e) { /* ignore */ }
      return; // the iPhone app handles it natively
    }
    try { if (sessionSupported()) g.navigator.audioSession.type = mixing() ? 'ambient' : 'playback'; } catch (e) { /* ignore */ }
    try {
      if (mixing()) {
        if (silentEl) silentEl.pause(); // an <audio> clip here would itself fight your music for the session
      } else {
        if (!silentEl) {
          silentEl = new Audio(makeSilentWav());
          silentEl.loop = true;
          silentEl.setAttribute('playsinline', '');
        }
        if (silentEl.paused) {
          var p = silentEl.play();
          if (p && p.catch) p.catch(function () {});
        }
      }
    } catch (e) { /* ignore */ }
  }

  // Two things can leave the shared AudioContext silently broken on iPhone, even
  // though nothing in the app crashed: recording ("My voice") hands the
  // microphone to the OS, and the "ambient" audio session used by "Keep music
  // playing" can be interrupted by the system (a call, another app, the phone
  // sleeping) and never hand playback fully back. Either one sets tainted, and
  // the context — and the session — are rebuilt the next time anything plays,
  // rather than trusting resume() alone.
  var tainted = false;

  function ensureCtx() {
    var rebuilding = !ctx || ctx.state === 'closed' || tainted;
    if (ctx && (ctx.state === 'closed' || tainted)) {
      try { ctx.close(); } catch (e) { /* ignore */ }
      ctx = null;
      tainted = false;
    }
    if (!ctx) {
      var AC = g.AudioContext || g.webkitAudioContext;
      if (AC) { try { ctx = new AC(); } catch (e) { ctx = null; } }
    }
    if (ctx && ctx.state !== 'running') { try { ctx.resume(); } catch (e) { /* ignore */ } }
    if (rebuilding) applySession(); // only when actually rebuilding, not on every play
    return ctx;
  }

  // Called once a recording session's microphone has been released.
  function noteMicUsed() { tainted = true; }

  // The "ambient" session (see applySession, below) is a newer part of Safari and
  // can report itself interrupted without recovering on its own. Watch for that
  // and force a rebuild next time something plays.
  try {
    if (g.navigator.audioSession) {
      g.navigator.audioSession.addEventListener('statechange', function () {
        if (g.navigator.audioSession.state === 'interrupted') tainted = true;
      });
    }
  } catch (e) { /* ignore */ }

  // 0.5 s of 8-bit mono silence as an object URL.
  function makeSilentWav() {
    var rate = 8000, n = 4000;
    var buf = new ArrayBuffer(44 + n);
    var v = new DataView(buf);
    function w(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate, true);
    v.setUint16(32, 1, true); v.setUint16(34, 8, true);
    w(36, 'data'); v.setUint32(40, n, true);
    for (var i = 0; i < n; i++) v.setUint8(44 + i, 128);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }

  // Does anything need the browser's built-in speech? (Only then does it need waking up.)
  function usesSystemSpeech() {
    var s = IT.store.settings();
    return !!(IT.voice && IT.voice.builtinFailed()) && (s.countdown === 'voice' || s.half === 'voice' || s.names);
  }

  function unlock() {
    ensureCtx();
    applySession();
    if (IT.voice) IT.voice.prepare();
    try {
      if ('speechSynthesis' in g && usesSystemSpeech()) {
        var u = new SpeechSynthesisUtterance(' ');
        u.volume = 0;
        g.speechSynthesis.speak(u);
      }
    } catch (e) { /* ignore */ }
  }

  function suspend() {
    try { if (silentEl) silentEl.pause(); } catch (e) { /* ignore */ }
    try { if ('speechSynthesis' in g) g.speechSynthesis.cancel(); } catch (e) { /* ignore */ }
  }

  // iPhone app: beeps are played by iOS itself (see WorkoutPlugin.swift) so they ignore the
  // silent switch and keep working with the screen locked. The notes from one cue are
  // collected and sent together, in a single call.
  var queued = [];
  function toneNative(freq, start, dur, gain) {
    queued.push({ freq: freq, start: start, dur: dur, gain: gain });
    if (queued.length > 1) return;
    Promise.resolve().then(function () {
      var notes = queued; queued = [];
      IT.native.playTones(notes).catch(function () {});
    });
  }

  function tone(freq, start, dur, gain) {
    if (IT.native && IT.native.ios) { toneNative(freq, start, dur, gain); return; }
    var c = ensureCtx();
    if (!c) return;
    var t = c.currentTime + start;
    var o = c.createOscillator();
    var gn = c.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    gn.gain.setValueAtTime(0.0001, t);
    gn.gain.exponentialRampToValueAtTime(Math.max(0.0005, gain), t + 0.015);
    gn.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(gn);
    gn.connect(c.destination);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  // A short, distinct sound for the start of each kind of section.
  // Levels were tuned at a 70% slider, so scale around that.
  function cue(type) {
    var s = IT.store.settings();
    if (!s.beep) return;
    var k = s.cueVolume / 0.7;
    switch (type) {
      case 'work':     tone(880, 0, 0.16, 0.22 * k); tone(1175, 0.18, 0.22, 0.22 * k); break;
      case 'rest':     tone(523, 0, 0.32, 0.2 * k); break;
      case 'getready': tone(660, 0, 0.2, 0.2 * k); break;
      case 'reset':    tone(587, 0, 0.16, 0.2 * k); tone(440, 0.18, 0.28, 0.2 * k); break;
      case 'finish':   tone(659, 0, 0.18, 0.22 * k); tone(784, 0.2, 0.18, 0.22 * k); tone(1047, 0.4, 0.4, 0.22 * k); break;
      default:         tone(660, 0, 0.2, 0.2 * k);
    }
  }

  // Phones don't say which voices are male or female, so match well-known names.
  var FEMALE = ['samantha', 'nicky', 'karen', 'moira', 'tessa', 'allison', 'ava', 'susan', 'victoria', 'kate', 'serena', 'fiona', 'zoe', 'joelle', 'martha', 'catherine', 'microsoft zira', 'google us english', 'google uk english female'];
  var MALE = ['aaron', 'alex', 'fred', 'daniel', 'rishi', 'gordon', 'arthur', 'oliver', 'lee', 'evan', 'tom', 'reed', 'ralph', 'eddy', 'microsoft david', 'microsoft mark', 'google uk english male'];

  function pickVoice(kind) {
    var vs;
    try { vs = g.speechSynthesis.getVoices() || []; } catch (e) { return null; }
    var en = vs.filter(function (v) { return /^en([-_]|$)/i.test(v.lang); });
    var names = kind === 'male' ? MALE : FEMALE;
    for (var i = 0; i < names.length; i++) {
      var hits = en.filter(function (v) { return v.name.toLowerCase().indexOf(names[i]) === 0; });
      if (hits.length) {
        var us = hits.filter(function (v) { return /en[-_]US/i.test(v.lang); });
        return us[0] || hits[0];
      }
    }
    return null;
  }

  // Which system voice is used, in words, for the Settings screen.
  function voiceInfo() {
    var vt = IT.voice ? IT.voice.active() : IT.store.settings().voiceType;
    if (vt === 'mine') {
      var st = IT.voice ? IT.voice.status() : { have: 0, total: 9 };
      return st.have ? st.have + ' of ' + st.total + ' phrases recorded. Anything not recorded uses the female voice.' : 'No phrases recorded yet.';
    }
    var kind = IT.voice ? IT.voice.builtinKind(vt) : 'female';
    var label = IT.voice ? IT.voice.BUILTIN[kind].label : 'Female';
    return label + ' voice built into the app. It plays as sound, so your music isn’t lowered.';
  }
  try {
    if ('speechSynthesis' in g) {
      g.speechSynthesis.getVoices(); // kicks off loading on iOS
      g.speechSynthesis.addEventListener('voiceschanged', function () {
        var el = g.document.getElementById('voice-info');
        if (el) el.textContent = voiceInfo();
      });
    }
  } catch (e) { /* ignore */ }

  // Synthesised speech in the chosen male / female voice.
  // Returns false when the browser has no speech, so callers can fall back to a beep.
  function say(text, opts) {
    try {
      if (!('speechSynthesis' in g)) return false;
      // Male or female phone voice, to match the chosen built-in voice as closely as it can.
      var vt = IT.voice ? IT.voice.active() : IT.store.settings().voiceType;
      var kind = (IT.voice && IT.voice.BUILTIN[vt] && IT.voice.BUILTIN[vt].male) ? 'male' : 'female';
      g.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      var v = pickVoice(kind);
      if (v) { u.voice = v; u.lang = v.lang; }
      else { u.lang = 'en-US'; if (kind === 'male') u.pitch = 0.7; }
      u.volume = opts && opts.volume != null ? opts.volume : 0.8;
      u.rate = (opts && opts.rate) || 1.05;
      g.speechSynthesis.speak(u);
      return true;
    } catch (e) { return false; }
  }

  // Say a phrase in whichever voice is chosen: my own recording if there is one for
  // this phrase, otherwise the built-in clip for that voice. The phone's own speech
  // is only a last resort, because on iPhone it lowers the music volume.
  function speak(key, text, volume) {
    // Female and Male are free; the personality voices and My voice need Pro.
    // Without Pro, IT.voice.active() swaps a Pro voice for Female.
    var vt = IT.voice ? IT.voice.active() : IT.store.settings().voiceType;
    if (vt === 'mine' && IT.voice && IT.voice.play(key, volume)) return true;
    var kind = IT.voice ? IT.voice.builtinKind(vt) : 'female';
    if (IT.voice && IT.voice.playBuiltin(kind, key, volume, function () { say(text, { volume: volume }); })) return true;
    return say(text, { volume: volume });
  }

  // Vibration. The Android app uses the phone's vibrator directly (works with the
  // screen off); the iPhone app asks iOS for its standard buzz (WorkoutPlugin.swift);
  // a browser uses navigator.vibrate where it exists. Safari on iPhone has neither, so
  // the Vibrate choice is hidden there. Returns false if it can't buzz.
  function canVibrate() {
    return !!(IT.native && (IT.native.available || IT.native.ios)) || typeof g.navigator.vibrate === 'function';
  }
  function buzz(pattern) {
    if (IT.native && (IT.native.available || IT.native.ios)) return IT.native.vibrate(pattern);
    try { if (typeof g.navigator.vibrate === 'function') return g.navigator.vibrate(pattern); } catch (e) { /* ignore */ }
    return false;
  }

  // The last-three-seconds call: 3 beeps, spoken 3-2-1, vibration, or nothing.
  function countdown(n) {
    var s = IT.store.settings();
    if (s.countdown === 'off') return;
    if (s.countdown === 'voice' && speak('n' + n, String(n), s.volume)) return;
    // short buzz on 3 and 2, a long one on 1 so you feel the section change coming
    if (s.countdown === 'vibrate' && buzz(n === 1 ? [450] : [150])) return;
    tone(880, 0, 0.14, 0.4 * s.volume);
  }

  // The halfway call inside a Work interval: spoken, a single beep, a double buzz, or nothing.
  function halfway() {
    var s = IT.store.settings();
    if (s.half === 'off') return;
    if (s.half === 'voice' && speak('half', 'Half way there', s.halfVolume)) return;
    if (s.half === 'vibrate' && buzz([150, 120, 150])) return;
    tone(1175, 0, 0.3, 0.45 * s.halfVolume);
  }

  // Settings-screen previews (each is started by a tap, which unlocks audio).
  function testCountdown() {
    unlock();
    countdown(3);
    setTimeout(function () { countdown(2); }, 1000);
    setTimeout(function () { countdown(1); }, 2000);
  }
  function testHalfway() {
    unlock();
    halfway();
  }
  // Spoken section names ("Work", "Rest", ...) when that setting is on.
  function announce(key, text) {
    var s = IT.store.settings();
    if (s.names) speak(key, text, s.namesVolume);
  }

  // Settings-screen sample of the chosen voice, whatever the countdown mode is.
  function testVoice() {
    unlock();
    var s = IT.store.settings();
    speak('n3', '3', s.volume);
    setTimeout(function () { speak('n2', '2', s.volume); }, 1000);
    setTimeout(function () { speak('n1', '1', s.volume); }, 2000);
    setTimeout(function () { speak('work', 'Work', s.volume); }, 3000);   // so you hear the voice's personality too
  }

  // Slider previews: one sample of whatever that slider controls.
  function preview(key) {
    unlock();
    if (key === 'halfVolume') halfway();
    else if (key === 'cueVolume') cue('work');
    else if (key === 'namesVolume') announce('work', 'Work');
    else countdown(3);
  }

  IT.audio = { unlock: unlock, suspend: suspend, cue: cue, say: say, countdown: countdown, halfway: halfway, announce: announce, testVoice: testVoice, voiceInfo: voiceInfo, context: ensureCtx, applySession: applySession, sessionSupported: sessionSupported, noteMicUsed: noteMicUsed,
    canVibrate: canVibrate, testCountdown: testCountdown, testHalfway: testHalfway, preview: preview };
})(self);
