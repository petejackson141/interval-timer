// App shell: routing, menus, settings, backup, and wiring every click to its action.
(function (g) {
  'use strict';
  var IT = (g.IT = g.IT || {});
  var M = IT.model, S = IT.store, ui = IT.ui, A = IT.audio;
  var doc = g.document;

  // ----- routing (#/ , #/new, #/edit/<id>, #/play/<id>) -----
  function route() {
    var parts = (g.location.hash || '#/').replace(/^#\/?/, '').split('/');
    var page = parts[0], id = parts[1];
    IT.library.leave(); IT.player.leave(); IT.builder.leave();
    ui.closeOverlay();
    // A locked workout (no Pro) can't be played or edited: show the library and the paywall.
    if ((page === 'play' || page === 'edit') && id && IT.library.locked(id)) {
      try { g.history.replaceState(null, '', '#/'); } catch (e) { /* ignore */ }
      IT.library.open();
      openPaywall();
      return;
    }
    if (page === 'play' && id) IT.player.open(id);
    else if (page === 'edit' && id) IT.builder.open(id);
    else if (page === 'new') IT.builder.open(null);
    else IT.library.open();
  }
  function go(hash) {
    if ((g.location.hash || '#/') === hash) route();
    else g.location.hash = hash;
  }

  // ----- menus -----
  function navBtn(act, ic, label, extra) {
    return '<button data-act="' + act + '"' + (extra || '') + '>' + ui.icon(ic) + label + '</button>';
  }
  function openDrawer() {
    var pid = IT.player.currentId();
    ui.drawer(
      '<div class="drawer-head"><strong>Interval Studio</strong><span>' + IT.RELEASE + '</span><span>Version ' + IT.VERSION + '</span></div>' +
      '<nav class="menu">' +
        navBtn('nav-home', 'list', 'My workouts') +
        navBtn('nav-new', 'plus', 'New workout') +
        (pid ? navBtn('nav-edit', 'edit', 'Edit this workout', ' data-id="' + ui.esc(pid) + '"') : '') +
        navBtn('settings', 'sliders', 'Settings') +
      '</nav>' +
      '<nav class="menu menu-foot">' + navBtn('help', 'help', 'How to use') + navBtn('privacy', 'list', 'Privacy policy') + navBtn('terms', 'list', 'Terms of use') + '</nav>' +
      // Exit app only exists in the Android app (a browser tab can't close itself).
      (IT.native && IT.native.available
        ? '<nav class="menu menu-foot">' + navBtn('exit-app', 'exit', 'Exit app', ' class="danger"') + '</nav>'
        : '')
    );
  }

  function setSwitch(key, title, desc) {
    var s = S.settings();
    return '<label class=\"setrow\"><span><b>' + title + '</b><small>' + desc + '</small></span>' +
      '<span class=\"switch\"><input type=\"checkbox\" data-set=\"' + key + '\"' + (s[key] ? ' checked' : '') + '><i></i></span></label>';
  }
  function setSeg(key, options) {
    // For the voice, show the one that actually plays (Female stands in for a Pro voice without Pro).
    var cur = key === 'voiceType' ? IT.voice.active() : S.settings()[key];
    return '<div class=\"seg\" role=\"group\">' + options.map(function (o) {
      var on = o[0] === cur;
      var lock = key === 'voiceType' && !IT.pro.has() && !IT.voice.isFree(o[0]);
      return '<button type=\"button\" class=\"' + (on ? 'on' : '') + '\" aria-pressed=\"' + on + '\" data-act=\"set-choice\" data-key=\"' + key + '\" data-val=\"' + o[0] + '\"' + (lock ? ' aria-label=\"' + o[1] + ', needs Interval Studio Pro\"' : '') + '>' + o[1] + (lock ? ui.icon('lock', 'seglock') : '') + '</button>';
    }).join('') + '</div>';
  }

  // One volume slider per sound setting; it dims while that sound is switched off.
  function setSlider(key, forKey, label) {
    var st = S.settings();
    var pct = Math.round(st[key] * 100);
    var off = st[forKey] === 'off' || st[forKey] === 'vibrate' || st[forKey] === false;   // no volume for vibration
    return '<div class="slider' + (off ? ' off' : '') + '" data-for="' + forKey + '"><span class="k">' + label + '</span>' +
      '<input type="range" min="5" max="100" step="5" value="' + pct + '" data-range="' + key + '" style="--p:' + pct + '%" aria-label="' + label + '">' +
      '<output>' + pct + '%</output></div>';
  }

  function myVoicePanel() {
    var st = IT.voice.status();
    return '<p class="setdesc">Record yourself saying the countdown and call-outs. You’ll be prompted for each phrase, one at a time.</p>' +
      '<div class="setbtns"><button class="btn" data-act="v-open">' + (st.have ? 'Record or re-record' : 'Record my voice') + '</button>' +
      (st.have ? '<button class="btn ghost" data-act="v-clear">Delete recordings</button>' : '') + '</div>';
  }

  function openSettings() {
    // The Vibrate choice only appears where the phone can actually vibrate (not Safari on iPhone).
    var vib = A.canVibrate() ? [['vibrate', 'Vibrate']] : [];
    ui.sheet(
      '<h2 class="sheet-title">Settings</h2>' +
      '<div class="vercard"><div><span class="vdate">Version ' + IT.VERSION + '</span><strong class="vrel">' + IT.RELEASE + '</strong></div>' +
        // The Android app is updated through the Play Store, so no button there.
        ((IT.native && (IT.native.available || IT.native.ios)) ? '' : '<button class="btn ghost" data-act="check-update">Check for updates</button>') + '</div>' +

      subscriptionSection() +

      '<section class="setsec"><h3>Voice</h3>' +
        '<p class="setdesc">Used wherever a setting below is set to Voice, and for section names.</p>' +
        (IT.pro.has() ? '' : '<p class="setdesc">Female and Male are free. <b>My voice and the personality voices are part of Interval Studio Pro.</b> <button class="linkbtn" data-act="paywall">Get Pro</button></p>') +
        setSeg('voiceType', [['female', 'Female'], ['male', 'Male'], ['mine', 'My voice']]) +
        '<p class="setdesc">Or pick a personality:</p>' +
        setSeg('voiceType', [['drill', 'Drill Sergeant'], ['hype', 'Hype Coach']]) +
        setSeg('voiceType', [['calm', 'Calm'], ['cheeky', 'Cheeky']]) +
        '<p class="setdesc" id="voice-info">' + ui.esc(A.voiceInfo()) + '</p>' +
        '<div id="myvoice"' + (S.settings().voiceType === 'mine' ? '' : ' hidden') + '>' + myVoicePanel() + '</div>' +
        '<button class="btn ghost wide" data-act="test-voice">Test voice</button>' +
      '</section>' +

      '<section class="setsec"><h3>Countdown</h3>' +
        '<p class="setdesc">Plays in the last 3 seconds of every section: three beeps, a spoken 3, 2, 1' + (A.canVibrate() ? ', or three buzzes (the last one longer)' : '') + '.</p>' +
        setSeg('countdown', [['beeps', '3 beeps'], ['voice', 'Voice']].concat(vib, [['off', 'Muted']])) +
        setSlider('volume', 'countdown', 'Volume') +
        '<button class="btn ghost wide" data-act="test-countdown">Test countdown</button>' +
      '</section>' +

      '<section class="setsec"><h3>Halfway call</h3>' +
        '<p class="setdesc">Halfway through each Work interval (10 seconds or longer). Voice says “Half way there”' + (A.canVibrate() ? '; Vibrate gives a double buzz' : '') + '.</p>' +
        setSeg('half', [['voice', 'Voice'], ['beep', 'Beep']].concat(vib, [['off', 'Muted']])) +
        setSlider('halfVolume', 'half', 'Volume') +
        '<button class="btn ghost wide" data-act="test-halfway">Test halfway call</button>' +
      '</section>' +

      '<section class="setsec"><h3>Section sounds</h3>' +
        setSwitch('beep', 'Sound cues', 'A short tone when a section starts') +
        setSlider('cueVolume', 'beep', 'Volume') +
        setSwitch('names', 'Say section names', 'Announces Work, Rest and so on') +
        setSlider('namesVolume', 'names', 'Volume') +
      '</section>' +

      ((IT.native && IT.native.ios)
        ? '<section class="setsec"><h3>Music and lock screen</h3>' +
            setSwitch('keepMusic', 'Keep my music playing', 'Music from other apps keeps playing under the beeps and voice, but iPhone then shows no workout card on the lock screen.') +
            '<p class="setdesc">Off (recommended): the lock screen shows the workout card with pause, previous and next, and music from other apps pauses while a workout runs. The beeps and voice always work, even with the silent switch on or the screen locked.</p>' +
          '</section>'
        : (IT.native && IT.native.available)
        ? '<section class="setsec"><h3>Music</h3>' +
            '<p class="setdesc">Music from other apps keeps playing under the beeps and voice.</p>' +
          '</section>'
        : '<section class="setsec"><h3>Music</h3>' +
        setSwitch('mix', 'Keep music playing', 'Your music keeps playing under the beeps and voice. The phone’s silent switch then mutes these sounds too.') +
        (A.sessionSupported()
          ? '<p class="setdesc">If the voice or beeps ever go quiet, or your music stops and doesn’t come back, turn this off — that mode is newer and unreliable on some iPhones. Off is fully dependable.</p>'
          : '<p class="setdesc"><b>Not supported in this browser.</b> This switch has no effect here — sound will always pause your music, the same as if it were off.</p>') +
      '</section>') +

      '<section class="setsec"><h3>Screen</h3>' +
        setSwitch('wake', 'Keep screen on', 'Stops the phone locking mid-workout') +
      '</section>' +

      '<section class="setsec"><h3>Library backup</h3>' +
        '<div class="setbtns"><button class="btn ghost" data-act="export">Export library</button>' +
        '<button class="btn ghost" data-act="import">Import library</button></div>' +
      '</section>' +

      '<section class="setsec"><h3>About</h3>' +
        '<p class="setdesc">No accounts, no ads, no tracking. Your workouts and recordings stay on this phone.</p>' +
        '<button class="btn ghost wide" data-act="privacy">Privacy policy</button>' +
        '<button class="btn ghost wide" data-act="terms">Terms of use</button>' +
      '</section>'
    );
    var sid = doc.getElementById('support-id');
    if (sid) IT.pro.supportId().then(function (id) { sid.textContent = id || 'not available yet'; });
  }

  // ----- Interval Studio Pro (Android app only) -----
  // Settings › Subscription: status, Manage subscription, Restore purchases and
  // the Support ID (Pete grants closed testers Pro to that ID in RevenueCat).
  function subscriptionSection() {
    if (!IT.pro.native) return '';
    var pro = IT.pro.has();
    return '<section class="setsec"><h3>Subscription</h3>' +
      '<div class="substatus"><b>' + (pro ? 'Interval Studio Pro' : 'Free version') + '</b>' +
        '<small>' + (pro ? 'Saving and every voice are switched on.' : 'One workout at a time, not saved. Female and Male voices.') + '</small></div>' +
      '<div class="setbtns">' +
        (pro ? '' : '<button class="btn" data-act="paywall">See Pro</button>') +
        '<button class="btn ghost" data-act="manage-sub">Manage subscription</button></div>' +
      '<button class="btn ghost wide" data-act="restore">Restore purchases</button>' +
      '<p class="setdesc">Support ID: <span id="support-id" class="sid">…</span> <button class="linkbtn" data-act="copy-support">Copy</button></p>' +
    '</section>';
  }

  // Redraw the current screen after Pro changes, but never interrupt a workout.
  function refreshScreen() {
    if (IT.player.isActive()) return;
    if (ui.isOverlayOpen()) ui.closeOverlay();
    route();
  }

  // The paywall. Prices come live from Google Play, in the user's own currency.
  var PW = { plans: null, pick: 'annual', busy: false };
  var K_SEEN = 'intervaltimer:paywallSeen';

  function paywallHead() {
    function li(t) { return '<li>' + ui.icon('check') + '<span>' + t + '</span></li>'; }
    return '<h2 class="sheet-title">Interval Studio Pro</h2>' +
      '<p class="pw-tag">Save every workout. Train with a personality.</p>' +
      '<ul class="pw-list">' +
        li('Unlimited saved workouts') +
        li('Personality voices: Drill Sergeant, Hype Coach, Calm and Cheeky') +
        li('Record your own voice') +
      '</ul>';
  }
  function paywallFoot() {
    return '<button class="btn ghost wide" data-act="pw-free">Continue with the free version</button>' +
      '<div class="pw-links"><button class="linkbtn" data-act="restore">Restore purchases</button><span>·</span>' +
      '<button class="linkbtn" data-act="privacy">Privacy</button><span>·</span>' +
      '<button class="linkbtn" data-act="terms">Terms</button></div>';
  }
  function planBtn(key, pkg) {
    var on = PW.pick === key;
    var per = key === 'annual' ? 'a year' : 'a month';
    return '<button class="pw-plan' + (on ? ' on' : '') + '" aria-pressed="' + on + '" data-act="pw-pick" data-plan="' + key + '">' +
      '<b>' + (key === 'annual' ? 'Yearly' : 'Monthly') + '</b><span>' + ui.esc(pkg.product.priceString) + ' ' + per + '</span></button>';
  }
  function renderPlans() {
    var el = doc.getElementById('pw-body');
    if (!el) return;
    var p = PW.plans;
    var pkg = p && p[PW.pick];
    if (!pkg) { renderOffline(); return; }
    var trial = IT.pro.hasTrial(pkg);
    var price = ui.esc(pkg.product.priceString);
    var per = PW.pick === 'annual' ? 'a year' : 'a month';
    var every = PW.pick === 'annual' ? 'every year' : 'every month';
    el.innerHTML =
      '<div class="pw-plans">' + (p.annual ? planBtn('annual', p.annual) : '') + (p.monthly ? planBtn('monthly', p.monthly) : '') + '</div>' +
      '<button class="btn wide" data-act="pw-buy">' + (trial ? 'Start 30-day free trial' : 'Subscribe') + '</button>' +
      '<p class="pw-fine">' + (trial
        ? 'Free for 30 days, then ' + price + ' ' + per + '. Renews automatically ' + every + ' until you cancel. Cancel in Google Play before the trial ends and you won’t be charged.'
        : price + ' ' + per + '. Renews automatically ' + every + ' until you cancel. Cancel any time in Google Play.') + '</p>' +
      paywallFoot();
  }
  function renderOffline() {
    var el = doc.getElementById('pw-body');
    if (!el) return;
    el.innerHTML = '<p class="setdesc">Connect to the internet to see the prices.</p>' +
      '<button class="btn wide" data-act="pw-retry">Try again</button>' + paywallFoot();
  }
  function loadPlans() {
    IT.pro.plans().then(function (p) {
      PW.plans = p;
      if (!p.annual && p.monthly) PW.pick = 'monthly';
      renderPlans();
    }, function () { PW.plans = null; renderOffline(); });
  }
  function openPaywall() {
    if (!IT.pro.native) return;
    PW.busy = false;
    try { g.localStorage.setItem(K_SEEN, '1'); } catch (e) { /* ignore */ }
    ui.sheet('<div class="paywall">' + paywallHead() + '<div id="pw-body"><p class="setdesc">Loading prices…</p></div></div>');
    loadPlans();
  }
  function paywallSeen() {
    try { return g.localStorage.getItem(K_SEEN) === '1'; } catch (e) { return true; }
  }

  function helpSection(title, bodyHTML) {
    return '<section class="setsec"><h3>' + title + '</h3>' + bodyHTML + '</section>';
  }
  function openHelp() {
    var inApp = !!(IT.native && IT.native.available); // the Android app, not the web version
    ui.sheet(
      '<h2 class="sheet-title">How to use Interval Studio</h2>' +

      helpSection('Building a workout',
        '<p class="setdesc">A workout is a list of sections, in the order they play:</p>' +
        '<ul class="help-list">' +
          '<li><b>Get ready</b> — a one-off countdown before the workout starts.</li>' +
          '<li><b>Work</b> and <b>Rest</b> — the seconds for one exercise and its break.</li>' +
          '<li><b>Exercises ×N</b> — repeats the sections above it (back to the last repeat count). N is how many exercises are in each set.</li>' +
          '<li><b>Rounds ×N</b> — repeats everything above it. N is how many sets you do in total.</li>' +
          '<li><b>Round rest</b> — a longer break, usually placed just before Rounds.</li>' +
        '</ul>' +
        '<p class="setdesc">Tap New workout, add sections with the + button, and tap a section to change its seconds or count, reorder it, duplicate it, or delete it. A coloured bracket shows what each Exercises or Rounds repeats. The total time at the top updates as you build. Saved workouts are edited from a card’s <b>⋯</b> menu or the menu’s “Edit this workout”.</p>'
      ) +

      helpSection('Running a workout',
        '<p class="setdesc">Tap a workout to open it, then the play button to start. Use the two side buttons to skip to the previous or next section. Tap the pill under the timer to switch between total time left and total time elapsed. The header colour and the outline below always show where you are.</p>' +
        (inApp
          ? '<p class="setdesc">The workout keeps running when you lock the phone or switch apps. A card on the lock screen and in the notifications shows the current section in its colour, with Previous, Pause and Next buttons. Tap the card to come back to the app.</p>' +
            '<p class="setdesc">The Back button never stops a workout: it just puts the app in the background. To stop, pause and tap the reset button at the top right.</p>'
          : '')
      ) +

      (inApp ? helpSection('Free and Pro',
        '<p class="setdesc">Without Pro you can build and run one workout at a time. It isn’t saved. You can use beeps or the Female and Male voices. The example workout is always free.</p>' +
        '<p class="setdesc">Interval Studio Pro saves every workout and unlocks the personality voices (Drill Sergeant, Hype Coach, Calm and Cheeky) and My voice, your own recordings. Pro has a 30-day free trial, which begins only when you start it through Google Play. It then renews automatically until you cancel. If Pro ends, your saved workouts stay on the phone, locked, and come back as soon as you subscribe again.</p>' +
        '<p class="setdesc">To change or cancel your subscription, go to Settings → Subscription → Manage subscription, which opens Google Play.</p>'
      ) : '') +

      helpSection('Sound and voice',
        '<p class="setdesc">In Settings you can choose:</p>' +
        '<ul class="help-list">' +
          '<li><b>Voice</b> — Female, Male, My voice (your own recordings), or a personality: Drill Sergeant, Hype Coach, Calm or Cheeky.</li>' +
          '<li><b>Countdown</b> — 3 beeps, voice, vibrate (Android and iPhone) or muted, for the last 3 seconds of every section.</li>' +
          '<li><b>Halfway call</b> — voice, beep, vibrate (Android and iPhone) or muted, halfway through a Work interval of 10 seconds or longer.</li>' +
          '<li><b>Section sounds</b> — a short tone and/or spoken names when a section starts.</li>' +
        '</ul>' +
        '<p class="setdesc">Each of these has its own volume slider. “My voice” walks you through recording each phrase; anything you skip uses the Female voice instead.</p>'
      ) +

      (inApp
        ? helpSection('The screen',
            '<p class="setdesc">“Keep screen on” (in Settings → Screen) stops the phone locking mid-workout. With it off, the workout and its sounds carry on with the screen locked.</p>'
          )
        : helpSection('Music and the screen',
            '<p class="setdesc">“Keep music playing” (in Settings → Music) lets the beeps and voice mix in over music from another app. Turning it off plays sound through the silent switch instead, but pauses your music. On iPhone the switch is “Keep my music playing”: off shows the workout card on the lock screen but pauses other apps’ music. “Keep screen on” (in Settings → Screen) stops the phone locking mid-workout.</p>'
          )) +

      helpSection('Backing up your library',
        inApp
          ? '<p class="setdesc">With Pro, your saved workouts are kept on this phone only, so make a backup now and then. Settings → Export library saves every workout as one file:</p>' +
            '<ul class="help-list">' +
              '<li><b>Save to a file</b> — choose Downloads on this phone, or Drive to keep a copy in your Google account.</li>' +
              '<li><b>Send or share…</b> — send it by WhatsApp, email or any other app, for example to move your workouts to a new phone.</li>' +
            '</ul>' +
            '<p class="setdesc">To bring workouts back, use Settings → Import library and choose the file. Your other workouts stay as they are; if a workout in the file is already on the phone, the copy in the file replaces it. Voice recordings aren’t included in the backup.</p>'
          : '<p class="setdesc">Settings → Library backup saves every workout as one file. On iPhone, choose “Save to Files”, then iCloud Drive (online) or On My iPhone (local). On Android, choose “Save on this phone” for your Downloads folder, or “Save to the cloud” and pick Drive. This backup doesn’t include voice recordings.</p>'
      ) +

      (inApp ? '' : helpSection('Adding this to your Home Screen',
        '<p class="setdesc">In Safari, tap the Share button, then “Add to Home Screen”. Opening it from there gives you a full-screen app that also works offline.</p>'
      ))
    );
  }

  // The privacy policy and the terms of use each live in one place: privacy.html
  // and terms.html (also the public pages linked from Google Play). Here a page is
  // loaded from the app's own files and shown in a sheet, so the app and the web
  // page can never say different things.
  //   file  = the page to load, e.g. 'terms.html'
  //   id    = the id of the <main> element holding the text ('policy' or 'terms')
  //   title = the heading shown above it in the sheet
  function openPage(file, id, title) {
    ui.closeOverlay();
    g.fetch(file).then(function (r) {
      if (!r.ok && r.status !== 0) throw new Error('missing');   // status 0 = a file bundled in the iPhone app
      return r.text();
    }).then(function (html) {
      var page = new g.DOMParser().parseFromString(html, 'text/html');
      var main = page.getElementById(id);
      if (!main) throw new Error('missing');
      ui.sheet('<h2 class="sheet-title">' + title + '</h2><div class="policy">' + main.innerHTML + '</div>');
    }).catch(function () {
      ui.toast('Couldn’t open the ' + title.toLowerCase() + '.');
    });
  }
  function openPrivacy() { openPage('privacy.html', 'policy', 'Privacy policy'); }
  function openTerms() { openPage('terms.html', 'terms', 'Terms of use'); }

  function backupFilename() {
    var d = new Date(), p = function (n) { return String(n).padStart(2, '0'); };
    return 'interval-studio-workouts-' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '.json';
  }
  function isIOS() {
    var ua = g.navigator.userAgent || '';
    return /iP(hone|ad|od)/.test(ua) || (g.navigator.platform === 'MacIntel' && g.navigator.maxTouchPoints > 1);
  }
  function isAndroid() { return /Android/i.test(g.navigator.userAgent || ''); }
  function canShareFiles() {
    if (!(g.navigator.share && g.navigator.canShare)) return false;
    try { return g.navigator.canShare({ files: [new g.File(['x'], 'x.txt', { type: 'text/plain' })] }); }
    catch (e) { return false; }
  }

  // Saves the file straight to the device (Downloads folder on Android / desktop).
  function downloadBackup() {
    var blob = new g.Blob([S.exportJSON()], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = doc.createElement('a');
    a.href = url; a.download = backupFilename();
    doc.body.appendChild(a); a.click(); doc.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    ui.toast('Saved to your Downloads folder');
  }

  // Opens the phone's own share sheet (Save to Files / iCloud Drive on iPhone,
  // Google Drive and other apps on Android). Some browsers only allow certain file
  // types, so if .json is refused it retries as plain text, then falls back.
  function shareBackup() {
    var text = S.exportJSON(), name = backupFilename();
    var files = [
      new g.File([text], name, { type: 'application/json' }),
      new g.File([text], name.replace(/\.json$/, '.txt'), { type: 'text/plain' })
    ];
    function attempt(i) {
      if (i >= files.length) return Promise.reject(new Error('share unavailable'));
      if (g.navigator.canShare && !g.navigator.canShare({ files: [files[i]] })) return attempt(i + 1);
      return g.navigator.share({ files: [files[i]], title: 'Interval Studio backup' }).catch(function (e) {
        if (e && e.name === 'AbortError') throw e; // the person closed the sheet
        return attempt(i + 1);
      });
    }
    attempt(0).catch(function (e) {
      if (e && e.name === 'AbortError') return;
      if (isIOS()) ui.toast('Couldn’t open the share sheet. Use “Copy to clipboard” below.');
      else { downloadBackup(); }
    });
  }

  // Inside the Android app: Android's own "Save as" screen and share sheet
  // (WorkoutPlugin.java). The browser download used by the web version does
  // nothing in the app, so it isn't offered there.
  // Inside the iPhone app: iOS's share sheet (WorkoutPlugin.swift), which also has "Save to Files".
  function openIosExport() {
    ui.sheet(
      '<h2 class="sheet-title">Export library</h2>' +
      '<p class="note">Saves every workout as one file, so you can keep it somewhere safe or move it to another phone.</p>' +
      '<button class="btn wide" data-act="n-share-export">Save or share…</button>' +
      '<p class="note">Choose <b>Save to Files</b> to keep it on this iPhone or in iCloud Drive, or send it by AirDrop, Messages, email or any other app.</p>'
    );
  }

  function openNativeExport() {
    ui.sheet(
      '<h2 class="sheet-title">Export library</h2>' +
      '<p class="note">Saves every workout as one file, so you can keep it somewhere safe or move it to another phone.</p>' +
      '<button class="btn wide" data-act="n-save-export">Save to a file</button>' +
      '<p class="note">Choose where it goes: <b>Downloads</b> on this phone, or <b>Drive</b> to keep a copy in your Google account.</p>' +
      '<button class="btn ghost wide" data-act="n-share-export">Send or share…</button>' +
      '<p class="note">Send it by WhatsApp or email, or to any other app.</p>'
    );
  }

  function openExport() {
    if (IT.native && IT.native.available) { openNativeExport(); return; }
    if (IT.native && IT.native.ios) { openIosExport(); return; }
    var share = canShareFiles();
    var ios = isIOS();
    var body;
    if (ios) {
      body = share
        ? '<button class="btn wide" data-act="share-export">Save to Files or iCloud Drive</button>' +
          '<p class="note">In the sheet that opens, tap “Save to Files”, then choose <b>iCloud Drive</b> (backed up online) or <b>On My iPhone</b> (kept on this phone only).</p>'
        : '';
    } else {
      body = '<button class="btn wide" data-act="dl-export">Save on this ' + (isAndroid() ? 'phone' : 'device') + '</button>' +
        '<p class="note">Saves the file to your Downloads folder.</p>' +
        (share
          ? '<button class="btn ghost wide" data-act="share-export">Save to the cloud or share…</button>' +
            '<p class="note">Opens the share sheet. Choose <b>Drive</b> to keep a copy in your Google account.</p>'
          : '');
    }
    ui.sheet(
      '<h2 class="sheet-title">Export library</h2>' +
      '<p class="note">Saves every workout as one file, so you can keep it somewhere safe or move it to another phone.</p>' +
      body +
      '<p class="note">Or copy the text below into a note or email.</p>' +
      '<textarea id="bk-text" readonly rows="5">' + ui.esc(S.exportJSON()) + '</textarea>' +
      '<button class="btn ghost wide" data-act="copy-export">Copy to clipboard</button>'
    );
  }
  function openImport() {
    var canFile = !!(g.window.File && g.window.FileReader);
    ui.sheet(
      '<h2 class="sheet-title">Import library</h2>' +
      '<p class="note">Workouts with the same ID are replaced; everything else is kept.</p>' +
      (canFile
        ? '<button class="btn wide" data-act="pick-import">Choose a file</button>' +
          '<input id="bk-file" type="file" accept="application/json,text/plain,.json,.txt" hidden>' +
          '<p class="note">Pick a backup made with Export library, from Downloads, Drive or anywhere else on the phone.</p>'
        // Fallback only for a browser that can't open files: paste the text instead.
        : '<p class="note">Paste exported text below.</p>' +
          '<textarea id="bk-text" rows="6" placeholder="Paste exported text here"></textarea>' +
          '<button class="btn ghost wide" data-act="do-import">Import</button>')
    );
  }

  // ----- actions -----
  var on = ui.on;
  on('menu', openDrawer);
  on('settings', openSettings);
  on('help', function () { ui.closeOverlay(); openHelp(); });
  on('privacy', openPrivacy);
  on('terms', openTerms);
  on('paywall', function () { ui.closeOverlay(); openPaywall(); });
  on('locked', function () { openPaywall(); });
  on('pw-free', function () { ui.closeOverlay(); });
  on('pw-retry', loadPlans);
  on('pw-pick', function (el) { PW.pick = el.getAttribute('data-plan'); renderPlans(); });
  on('pw-buy', function (el) {
    if (PW.busy || !PW.plans || !PW.plans[PW.pick]) return;
    PW.busy = true;
    el.disabled = true;
    el.textContent = 'Opening Google Play…';
    IT.pro.buy(PW.plans[PW.pick]).then(function (r) {
      PW.busy = false;
      if (r.pro) { ui.closeOverlay(); refreshScreen(); ui.toast('Welcome to Interval Studio Pro'); }
      else renderPlans();   // cancelled: back to the paywall, no message
    }, function () {
      PW.busy = false;
      renderPlans();
      ui.toast('The payment didn’t go through, so you haven’t been charged.');
    });
  });
  on('restore', function () {
    ui.toast('Checking Google Play…');
    IT.pro.restore().then(function (pro) {
      if (pro) { ui.closeOverlay(); refreshScreen(); ui.toast('Interval Studio Pro restored'); }
      else ui.toast('No Pro subscription found on this Google account');
    }, function () { ui.toast('Couldn’t reach Google Play. Check your connection and try again.'); });
  });
  on('manage-sub', function () { g.location.href = IT.pro.manageLink(); });
  on('copy-support', function () {
    var el = doc.getElementById('support-id');
    var text = el ? el.textContent : '';
    if (!text || text === '…') return;
    if (g.navigator.clipboard && g.navigator.clipboard.writeText) {
      g.navigator.clipboard.writeText(text).then(function () { ui.toast('Support ID copied'); }, function () { ui.toast(text); });
    } else ui.toast(text);
  });
  on('close-overlay', function () { ui.closeOverlay(); });
  on('dlg-yes', function () { ui.settleDialog(true); ui.closeOverlay(); });
  on('dlg-no', function () { ui.settleDialog(false); ui.closeOverlay(); });
  on('toast-action', function () {
    var t = doc.getElementById('toast');
    var a = t._action;
    t.hidden = true;
    if (a && a.fn) a.fn();
  });

  // Leaving the workout screen stops the timer, so ask first while one is in progress.
  function leaveWorkout(fn) {
    if (!IT.player.isActive()) { fn(); return; }
    ui.confirmDialog({ title: 'End this workout?', body: 'The timer will stop.', ok: 'End workout', danger: true })
      .then(function (yes) { if (yes) fn(); });
  }
  on('nav-home', function () { leaveWorkout(function () { ui.closeOverlay(); go('#/'); }); });
  on('nav-new', function () { leaveWorkout(function () { ui.closeOverlay(); go('#/new'); }); });
  on('nav-edit', function (el) { var id = el.getAttribute('data-id'); leaveWorkout(function () { ui.closeOverlay(); go('#/edit/' + id); }); });
  // Exit app (Android only): ask first if a workout is running, stop it, then close.
  on('exit-app', function () {
    leaveWorkout(function () {
      ui.closeOverlay();
      IT.player.leave();
      IT.native.exitApp();
    });
  });
  on('new', function () { go('#/new'); });
  on('play', function (el) { go('#/play/' + el.getAttribute('data-id')); });

  on('card-menu', function (el) { IT.library.cardMenu(el.getAttribute('data-id')); });
  on('m-play', function (el) { ui.closeOverlay(); go('#/play/' + el.getAttribute('data-id')); });
  on('m-edit', function (el) { ui.closeOverlay(); go('#/edit/' + el.getAttribute('data-id')); });
  on('m-dup', function (el) {
    S.duplicate(el.getAttribute('data-id'));
    ui.closeOverlay();
    route();
    ui.toast('Duplicated');
  });
  on('m-del', function (el) {
    var id = el.getAttribute('data-id');
    var w = S.get(id);
    if (!w) return;
    ui.confirmDialog({ title: 'Delete “' + w.name + '”?', body: 'This can’t be undone.', ok: 'Delete', danger: true })
      .then(function (yes) {
        if (!yes) return;
        S.remove(id);
        route();
        ui.toast('Deleted');
      });
  });

  on('p-play', function () { IT.player.toggle(); });
  on('p-reset', function () { IT.player.reset(); });
  on('p-next', function () { IT.player.next(); });
  on('p-prev', function () { IT.player.prev(); });
  on('p-pill', function () { IT.player.togglePill(); });

  var b = IT.builder;
  on('b-cancel', function () { b.cancel(); });
  on('b-save', function () { b.save(); });
  on('b-select', function (el) { b.select(el.getAttribute('data-id')); });
  on('b-step', function (el) { b.step(parseInt(el.getAttribute('data-d'), 10)); });
  on('b-add', function (el) { b.openPicker(el.getAttribute('data-after')); });
  on('b-addbelow', function () { b.addBelow(); });
  on('b-pick', function (el) { b.pick(el.getAttribute('data-type')); });
  on('b-up', function () { b.move(-1); });
  on('b-down', function () { b.move(1); });
  on('b-dup', function () { b.duplicate(); });
  on('b-del', function () { b.remove(); });
  on('b-starter', function () { b.starter(); });

  function dimSlider(key, off) {
    var sl = doc.querySelector('.slider[data-for="' + key + '"]');
    if (sl) sl.classList.toggle('off', off);
  }
  on('set-choice', function (el) {
    // Female and Male are free; any other voice needs Pro (the stored choice is left as it is).
    if (el.getAttribute('data-key') === 'voiceType' && !IT.pro.has() && !IT.voice.isFree(el.getAttribute('data-val'))) { ui.closeOverlay(); openPaywall(); return; }
    S.setSetting(el.getAttribute('data-key'), el.getAttribute('data-val'));
    dimSlider(el.getAttribute('data-key'), el.getAttribute('data-val') === 'off' || el.getAttribute('data-val') === 'vibrate');
    if (el.getAttribute('data-key') === 'voiceType') {
      var mv = doc.getElementById('myvoice');
      if (mv) mv.hidden = el.getAttribute('data-val') !== 'mine';
      var vi = doc.getElementById('voice-info');
      if (vi) vi.textContent = A.voiceInfo();
    }
    // The voice choice is split over several rows, so look at all of its buttons.
    var sibs = el.getAttribute('data-key') === 'voiceType'
      ? doc.querySelectorAll('button[data-act="set-choice"][data-key="voiceType"]')
      : el.parentNode.querySelectorAll('button');
    for (var i = 0; i < sibs.length; i++) {
      var on = sibs[i] === el;
      sibs[i].classList.toggle('on', on);
      sibs[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  });
  function stopTestSound() {
    setTimeout(function () { if (!IT.player.isRunning()) A.suspend(); }, 3500);
  }
  on('test-countdown', function () { A.testCountdown(); stopTestSound(); });
  on('test-voice', function () {
    A.testVoice(); stopTestSound();
  });
  on('test-halfway', function () { A.testHalfway(); stopTestSound(); });
  on('export', openExport);
  on('import', openImport);
  on('share-export', shareBackup);
  on('dl-export', downloadBackup);
  on('n-save-export', function () {
    IT.native.saveFile(backupFilename(), S.exportJSON()).then(function (r) {
      if (r && r.saved) { ui.closeOverlay(); ui.toast('Backup saved'); }
    }, function () { ui.toast('Couldn’t save the file. Try “Send or share…” instead.'); });
  });
  on('n-share-export', function () {
    IT.native.shareFile(backupFilename(), S.exportJSON()).catch(function () { ui.toast('Couldn’t open the share sheet.'); });
  });
  on('copy-export', function () {
    var ta = doc.getElementById('bk-text');
    var text = ta.value;
    function fallback() {
      ta.focus(); ta.select();
      try { doc.execCommand('copy'); ui.toast('Copied'); } catch (e) { ui.toast('Select the text and copy it'); }
    }
    if (g.navigator.clipboard && g.navigator.clipboard.writeText) {
      g.navigator.clipboard.writeText(text).then(function () { ui.toast('Copied'); }, fallback);
    } else fallback();
  });
  on('pick-import', function () {
    var input = doc.getElementById('bk-file');
    if (input) input.click();
  });
  function runImport(text) {
    try {
      var n = S.importJSON(text);
      ui.closeOverlay();
      route();
      ui.toast('Imported ' + n + (n === 1 ? ' workout' : ' workouts'));
    } catch (e) {
      ui.toast('That file isn’t a valid export');
    }
  }
  on('do-import', function () {
    var ta = doc.getElementById('bk-text');
    runImport(ta.value);
  });

  // ----- updates -----
  // A home-screen app can stay suspended for days and never reload, so look for a
  // newer version whenever the app comes back to the front.
  var lastCheck = 0;
  function applyUpdate() {
    function done() { g.location.reload(); }
    try {
      if (g.caches) {
        g.caches.keys().then(function (keys) {
          return Promise.all(keys.filter(function (k) { return k.indexOf('intervaltimer-') === 0; })
            .map(function (k) { return g.caches.delete(k); }));
        }).then(done, done);
      } else done();
    } catch (e) { done(); }
  }
  function checkUpdate(manual) {
    if (IT.native && (IT.native.available || IT.native.ios)) return; // the apps update through their stores
    if (!manual && Date.now() - lastCheck < 60000) return;
    lastCheck = Date.now();
    if (g.navigator.onLine === false) { if (manual) ui.toast('You’re offline. Connect to check for updates.'); return; }
    g.fetch('js/config.js', { cache: 'no-store' }).then(function (r) { return r.text(); }).then(function (t) {
      var m = /VERSION\s*=\s*'([^']+)'/.exec(t);
      if (!m) { if (manual) ui.toast('Couldn’t check for updates.'); return; }
      if (m[1] === IT.VERSION) { if (manual) ui.toast('You’re on the latest version'); return; }
      if (IT.player.isRunning()) return; // never interrupt a workout
      var hash = g.location.hash || '#/';
      if (manual || hash === '#/' || hash === '#') {
        if (manual) ui.toast('Updating…');
        applyUpdate();
      } else {
        ui.toast('New version ' + m[1] + ' is ready', { label: 'Reload', fn: applyUpdate });
      }
    }).catch(function () { if (manual) ui.toast('Couldn’t check for updates.'); });
  }
  on('check-update', function () { checkUpdate(true); });
  doc.addEventListener('change', function (e) {
    if (e.target && e.target.id === 'bk-file' && e.target.files && e.target.files[0]) {
      var reader = new FileReader();
      reader.onload = function () { runImport(String(reader.result || '')); };
      reader.onerror = function () { ui.toast('Couldn’t read that file'); };
      reader.readAsText(e.target.files[0]);
    }
  });
  doc.addEventListener('visibilitychange', function () { if (!doc.hidden) { checkUpdate(false); A.context(); } });

  // ----- global listeners -----
  doc.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (el) ui.dispatch(el, e);
  });
  doc.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && ui.isOverlayOpen() && !ui.isOverlaySticky()) { ui.closeOverlay(); return; }
    var t = e.target;
    if ((e.key === 'Enter' || e.key === ' ') && t.getAttribute && t.getAttribute('role') === 'button') {
      e.preventDefault();
      t.click();
      return;
    }
    if (e.key === 'Enter' && t.tagName === 'INPUT') t.blur();
  });
  doc.addEventListener('input', function (e) {
    var t = e.target;
    if (t.id === 'b-name') b.setName(t.value);
    else if (t.id === 'b-val') b.typed(t);
    else if (t.getAttribute && t.getAttribute('data-range')) {
      var pct = parseInt(t.value, 10);
      S.setSetting(t.getAttribute('data-range'), pct / 100);
      t.style.setProperty('--p', pct + '%');
      var out = t.parentNode.querySelector('output');
      if (out) out.textContent = pct + '%';
    }
  });
  doc.addEventListener('change', function (e) {
    var t = e.target;
    if (t.id === 'b-val') b.typedDone(t);
    else if (t.getAttribute && t.getAttribute('data-range')) { A.preview(t.getAttribute('data-range')); if (!IT.player.isRunning()) setTimeout(A.suspend, 3000); }
    else if (t.getAttribute && t.getAttribute('data-set')) { S.setSetting(t.getAttribute('data-set'), t.checked); dimSlider(t.getAttribute('data-set'), !t.checked); if (t.getAttribute('data-set') === 'mix') A.applySession(); }
  });
  doc.addEventListener('focusin', function (e) {
    if (e.target.classList && e.target.classList.contains('num')) {
      var t = e.target;
      setTimeout(function () { try { t.select(); } catch (err) { /* ignore */ } }, 0);
    }
  });

  // Android Back button / back swipe (called from MainActivity.java).
  // Returns 'handled' if the app dealt with it, or 'exit' to send the app to
  // the background. Back never closes the app, so a workout keeps running.
  IT.back = function () {
    if (ui.isOverlayOpen()) { ui.closeOverlay(); return 'handled'; }
    var page = (g.location.hash || '#/').replace(/^#\/?/, '').split('/')[0];
    if (page === 'play') {
      if (IT.player.isActive()) return 'exit';
      go('#/');
      return 'handled';
    }
    if (page === 'edit' || page === 'new') { b.cancel(); return 'handled'; }
    return 'exit';
  };

  IT.openSettings = openSettings;
  g.addEventListener('hashchange', route);

  S.migrateOnce();
  S.seedOnce();
  route();

  // Start RevenueCat. The paywall shows once on first launch (with "Continue with
  // the free version"); after that only when someone taps something locked.
  IT.pro.onChange(refreshScreen);
  IT.pro.start().then(function () {
    if (IT.pro.native && !IT.pro.has() && !paywallSeen() && !ui.isOverlayOpen() && !IT.player.isActive()) openPaywall();
  });

  if ('serviceWorker' in g.navigator) {
    g.addEventListener('load', function () {
      g.navigator.serviceWorker.register('sw.js').then(function (reg) { return reg.update(); }).catch(function () {});
    });
  }
})(self);
