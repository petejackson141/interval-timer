// Bridge to the Android lock-screen workout card (WorkoutPlugin.java).
// Only does anything inside the Android app; in the browser version
// IT.native.available is false and every call is ignored.
//
// There's no bundler in this project, so instead of importing @capacitor/core
// this talks to the native plugin through the window.Capacitor object that the
// Android app injects into the page.
(function (g) {
  'use strict';
  var IT = (g.IT = g.IT || {});
  var C = g.Capacitor;
  var NAME = 'WorkoutNotification';
  var ok = false;      // the Android app
  var ios = false;     // the iPhone app (WorkoutPlugin.swift): sound + keep-alive so far
  var active = false;

  try {
    ok = !!(C && C.isNativePlatform && C.isNativePlatform() && C.getPlatform() === 'android' &&
      C.nativePromise && C.addListener && (!C.isPluginAvailable || C.isPluginAvailable(NAME)));
    if (ok) {
      // Button presses on the card (prev / toggle / play / pause / next) and the
      // 4-times-a-second "tick" that keeps the timer going with the screen off.
      C.addListener(NAME, 'action', function (e) {
        var a = e && e.action;
        if (!a || !IT.player) return;
        if (a === 'tick') IT.player.pulse();
        else IT.player.remote(a);
      });
    }
  } catch (e) { ok = false; }

  // The iPhone app has the same plugin name. "available" stays Android-only for now,
  // because it also switches on Android-only things (Exit app, Save as, Vibrate).
  try {
    ios = !ok && !!(C && C.isNativePlatform && C.isNativePlatform() && C.getPlatform() === 'ios' &&
      C.nativePromise && C.addListener && (!C.isPluginAvailable || C.isPluginAvailable(NAME)));
    if (ios) {
      // The 4-times-a-second "tick" that keeps the timer and sound cues going with the screen locked.
      C.addListener(NAME, 'action', function (e) {
        var a = e && e.action;
        if (!a || !IT.player) return;
        if (a === 'tick') IT.player.pulse();
        else IT.player.remote(a);
      });
    }
  } catch (e) { ios = false; }

  function call(method, data) {
    try {
      var p = C.nativePromise(NAME, method, data || {});
      if (p && p.catch) p.catch(function () {});
    } catch (e) { /* ignore */ }
  }

  function update(state) {
    if (!ok && !ios) return;
    active = true;
    if (ios) {
      // iPhone: "Keep my music playing" means no lock-screen card (see WorkoutPlugin.swift)
      state = Object.assign({}, state, { keepMusic: !!(IT.store && IT.store.settings().keepMusic) });
    }
    call('update', state);
  }

  function stop() {
    if (!(ok || ios) || !active) return;
    active = false;
    call('stop');
  }

  // Menu > Exit app: removes the lock-screen card and closes the Android app.
  function exitApp() {
    if (!ok) return;
    active = false;
    call('exitApp');
  }

  // Settings > Vibrate: buzz the phone. pattern = [on, off, on, ...] in milliseconds.
  function vibrate(pattern) {
    if (!ok && !ios) return false;
    call('vibrate', { pattern: pattern });
    return true;
  }

  // Library backup. Both return a promise; they reject outside the Android app.
  function ask(method, data) {
    if (!ok && !ios) return Promise.reject(new Error('Not in the Android or iPhone app'));
    try { return Promise.resolve(C.nativePromise(NAME, method, data)); }
    catch (e) { return Promise.reject(e); }
  }
  function saveFile(name, text) { return ok ? ask('saveFile', { name: name, text: text }) : Promise.reject(new Error('Android only')); }   // iPhone: the share sheet has "Save to Files"   // -> { saved: true/false }
  function shareFile(name, text) { return ask('shareFile', { name: name, text: text }); }

  // iPhone only: beeps and voice clips played by iOS itself (they ignore the silent switch,
  // mix with music and keep working with the screen locked). Both return a promise.
  function playTones(notes) {
    if (!ios) return Promise.reject(new Error('Not in the iPhone app'));
    try { return Promise.resolve(C.nativePromise(NAME, 'playTones', { notes: notes })); }
    catch (e) { return Promise.reject(e); }
  }
  function playClip(path, volume) {
    if (!ios) return Promise.reject(new Error('Not in the iPhone app'));
    try { return Promise.resolve(C.nativePromise(NAME, 'playClip', { path: path, volume: volume })); }
    catch (e) { return Promise.reject(e); }
  }

  // iPhone only: opens iOS's own file picker; resolves { text } (null if cancelled). Used by Import library.
  function importFile() {
    if (!ios) return Promise.reject(new Error('Not in the iPhone app'));
    try { return Promise.resolve(C.nativePromise(NAME, 'importFile', {})); }
    catch (e) { return Promise.reject(e); }
  }

  // iPhone only: hand over one "My voice" recording (a WAV file as base64) so iOS can play it
  // itself later, with the screen locked. Play it afterwards with playClip('mine/<key>', volume).
  function loadClip(key, wavBase64) {
    if (!ios) return Promise.reject(new Error('Not in the iPhone app'));
    try { return Promise.resolve(C.nativePromise(NAME, 'loadClip', { key: key, wav: wavBase64 })); }
    catch (e) { return Promise.reject(e); }
  }

  IT.native = { available: ok, ios: ios, playTones: playTones, playClip: playClip, loadClip: loadClip, importFile: importFile, update: update, stop: stop, exitApp: exitApp, vibrate: vibrate, saveFile: saveFile, shareFile: shareFile };
})(self);
