// Interval Studio Pro: answers one question for the rest of the app,
// "does this user have Pro?", and runs the purchase / restore calls.
//
// Like native.js, it talks to the native plugin (RevenueCat) through the
// window.Capacitor object, because this project has no bundler.
// On the web version (GitHub Pages) everyone has Pro (decided 7 Dec).
//
// A running workout never changes halfway: a new status that arrives
// during a workout waits until settle() is called when the workout ends.
(function (g) {
  'use strict';
  var IT = (g.IT = g.IT || {});
  var C = g.Capacitor;

  var API_KEY = 'goog_zxnvNqHnszjFRNQCAIBORBQBobq';       // RevenueCat public Google key (safe to be public)
  var ENTITLEMENT = 'interval_studio_pro';   // RevenueCat entitlement identifier
  var CACHE_KEY = 'it.pro';                  // last known status, so the app opens in the right state

  // Each call goes straight to the native plugin with nativePromise (the
  // app has no @capacitor/core JavaScript, so there's no registerPlugin).
  var P = null;
  try {
    if (C && C.isNativePlatform && C.isNativePlatform() && C.getPlatform() === 'android' &&
        C.nativePromise && (!C.isPluginAvailable || C.isPluginAvailable('Purchases'))) {
      var call = function (method) {
        return function (data) { return C.nativePromise('Purchases', method, data || {}); };
      };
      P = {
        configure: call('configure'), getCustomerInfo: call('getCustomerInfo'), getOfferings: call('getOfferings'),
        purchasePackage: call('purchasePackage'), restorePurchases: call('restorePurchases'), getAppUserID: call('getAppUserID')
      };
    }
  } catch (e) { P = null; }
  var native = !!P;

  var pro = !native;           // web: always Pro
  var pending = null;          // status waiting for the workout to end
  var manageUrl = '';          // Google Play page where the user manages or cancels
  var listeners = [];

  if (native) {
    try { pro = g.localStorage.getItem(CACHE_KEY) === '1'; } catch (e) { /* ignore */ }
  }

  function hasPro(info) {
    return !!(info && info.entitlements && info.entitlements.active &&
      info.entitlements.active[ENTITLEMENT]);
  }

  function workoutRunning() {
    return !!(IT.player && IT.player.isActive && IT.player.isActive());   // running or paused
  }

  // Take RevenueCat's customer info and update the status (unless a workout is running).
  function apply(info) {
    if (!info) return;
    if (info.managementURL) manageUrl = info.managementURL;
    var now = hasPro(info);
    if (workoutRunning()) { pending = info; return; }
    pending = null;
    if (now === pro) return;
    pro = now;
    try { g.localStorage.setItem(CACHE_KEY, pro ? '1' : '0'); } catch (e) { /* ignore */ }
    listeners.forEach(function (fn) { try { fn(pro); } catch (e) { /* ignore */ } });
  }

  // Ask RevenueCat again (it answers from its cache when there's no signal).
  function refresh() {
    if (!native) return Promise.resolve(pro);
    return Promise.resolve(P.getCustomerInfo())
      .then(function (r) { apply(r && r.customerInfo); return pro; })
      .catch(function () { return pro; });
  }

  // Called once when the app opens.
  function start() {
    if (!native) return Promise.resolve(pro);
    return Promise.resolve(P.configure({ apiKey: API_KEY }))
      .then(refresh)
      .then(function () {
        // Renewals, cancellations and lapses are picked up when the app comes back to the front.
        g.document.addEventListener('visibilitychange', function () {
          if (g.document.visibilityState === 'visible') refresh();
        });
        return pro;
      })
      .catch(function () { return pro; });
  }

  // The monthly and yearly packages from the "default" offering, with live prices.
  function plans() {
    if (!native) return Promise.reject(new Error('Not in the Android app'));
    return Promise.resolve(P.getOfferings()).then(function (o) {
      var cur = o && o.current;
      if (!cur) throw new Error('No offering');
      return { monthly: cur.monthly || null, annual: cur.annual || null };
    });
  }

  // Buy one package. Resolves { pro: true/false, cancelled: true/false }.
  function buy(pkg) {
    if (!native) return Promise.reject(new Error('Not in the Android app'));
    return Promise.resolve(P.purchasePackage({ aPackage: pkg }))
      .then(function (r) {
        var info = r && r.customerInfo;
        apply(info);
        return { pro: hasPro(info), cancelled: false };   // straight from Google, even mid-workout
      })
      .catch(function (e) {
        var cancelled = !!(e && (e.userCancelled || (e.data && e.data.userCancelled) || String(e.code) === '1'));
        if (cancelled) return { pro: pro, cancelled: true };
        throw e;
      });
  }

  // Settings / paywall: Restore purchases.
  function restore() {
    if (!native) return Promise.resolve(pro);
    return Promise.resolve(P.restorePurchases())
      .then(function (r) { var info = r && r.customerInfo; apply(info); return hasPro(info); });
  }

  // Settings: the Support ID that Pete grants Pro to in RevenueCat (closed testers).
  function supportId() {
    if (!native) return Promise.resolve('');
    return Promise.resolve(P.getAppUserID())
      .then(function (r) { return (r && r.appUserID) || ''; })
      .catch(function () { return ''; });
  }

  // Does Google offer this person the free trial on this plan? (Google decides:
  // someone who has had the trial before gets no free phase.)
  function hasTrial(pkg) {
    var p = pkg && pkg.product;
    if (!p) return false;
    var opt = p.defaultOption;
    if (opt && opt.freePhase) return true;
    return !!(p.introPrice && p.introPrice.price === 0);
  }

  // Settings: Manage subscription opens this Google Play page.
  function manageLink() {
    return manageUrl || 'https://play.google.com/store/account/subscriptions?package=com.petejackson.intervalstudio';
  }

  // Call when a workout ends, so a status that arrived mid-workout is applied.
  function settle() { if (pending) apply(pending); }

  function onChange(fn) { listeners.push(fn); }

  IT.pro = {
    native: native,
    has: function () { return pro; },
    start: start, refresh: refresh, plans: plans, buy: buy, restore: restore,
    supportId: supportId, settle: settle, onChange: onChange, hasTrial: hasTrial, manageLink: manageLink
  };
})(self);
