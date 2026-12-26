#!/bin/bash
# Interval Studio - save and sync for the iPhone version.
# Only works on the "ios-version" branch, so it can never touch main (the Android app).
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"   # so node, npx and git are found

finish() { echo; read -r -p "Press Enter to finish. " _; exit "$1"; }
fail() {
  echo
  echo "! $1"
  echo "Copy ALL the text above and send it to Claude."
  finish 1
}
cd "$(dirname "$0")" || fail "Can't find the interval-timer folder."
echo "Interval Studio - save and sync (iPhone version)"; echo
BR=$(git branch --show-current)
[ "$BR" = "ios-version" ] || fail "STOP: you are on '$BR', not ios-version. Nothing was saved."
[ -d node_modules/@capacitor/cli ] || fail "node_modules is missing or incomplete. In Terminal, go to this app's folder and run:  npm ci   Then try again."
git fetch -q origin || fail "Couldn't reach GitHub. Nothing was saved. Check the internet."
# If this branch is already on GitHub, stop when GitHub has newer work than this Mac.
if git rev-parse -q --verify "origin/ios-version" >/dev/null; then
  BEHIND=$(git rev-list --count "HEAD..origin/ios-version") || fail "Couldn't compare with GitHub. Nothing was saved."
  [ "$BEHIND" = "0" ] || fail "GitHub has $BEHIND newer change(s) on ios-version that this Mac doesn't have. Nothing was saved."
fi
read -r -p "Describe this change, then press Enter: " MSG
MSG="${MSG:-iOS update $(date '+%d.%m.%Y %H:%M')}"
git add -A || fail "git add failed."
if git diff --cached --quiet; then
  echo "No file changes to save."
else
  git commit -m "$MSG" || fail "git commit failed."
fi
git push -u origin ios-version || fail "The upload to GitHub failed."
npx cap sync ios || fail "Saved to GitHub, but npx cap sync failed."
echo
echo "Done. Now press Run in Xcode."
finish 0
