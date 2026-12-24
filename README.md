# AdBlocker

A Manifest V3 content blocker for Chrome, compatible with uBlock Origin's filter
syntax and filter lists, with dedicated YouTube and Twitch ad blocking. Free and
open source (GPLv3), no account, no tracking.

## Install

### Windows

**[Download AdBlocker-Setup.exe](https://github.com/rockenrooster/AdBlocker/releases/latest/download/AdBlocker-Setup.exe)**
and run it. No administrator rights are needed.

1. If Windows shows "Windows protected your PC", click **More info**, then
   **Run anyway**: the installer isn't code-signed. Its SHA-256 is on the
   [releases page](https://github.com/rockenrooster/AdBlocker/releases/latest).
2. Choose whether the filter lists update themselves once a day (recommended).
3. A page opens in Chrome with the last step and copy buttons: turn on
   **Developer mode**, click **Load unpacked** and pick AdBlocker's folder.
   Chrome lets no installer do that for extensions from outside its store.

Turn off any other ad blocker, so the two don't interfere.

**New versions:** AdBlocker asks GitHub once a day whether there is a newer
version, and the popup then shows a **Download** button. Run the new installer:
it updates your copy and keeps your settings. Nothing is installed without you.
The request holds nothing about you, but GitHub sees your IP address, as with
any website; turn it off in Settings > General.

To remove it: Windows Settings > Apps > AdBlocker, then **Remove** in
`chrome://extensions`.

### Mac, Linux, or without the installer

1. Download [AdBlocker.zip](https://github.com/rockenrooster/AdBlocker/releases/latest/download/AdBlocker.zip)
   and unpack it in a folder you keep.
2. Open `chrome://extensions`, turn on **Developer mode**, click
   **Load unpacked** and select that folder.

This copy doesn't update its filter lists by itself: download the zip again
from time to time, or [build it](#building). To update, replace the files in the
same folder, then click the reload arrow on AdBlocker in `chrome://extensions`.

Requires Chrome 141 or later.

## Features

- **Network filtering**: uBlock Origin filters, EasyList, EasyPrivacy, Peter Lowe's
  list and the Online Malicious URL Blocklist (plus 13 optional lists: AdGuard,
  annoyances, cookie notices, regional lists) compiled into Chrome's native
  declarativeNetRequest engine. Supports `$important`, `$redirect` (neutered
  surrogate scripts and media), `$removeparam`, `$csp`, `$permissions`,
  `$header` (response header matching), `$urlskip` (skips tracking redirects),
  `$popup`, `$popunder`, `$denyallow`, `$to`, `$from`, `$top`, `$method`,
  `$ipaddress` (IP-address URLs, as uBO does on Chromium), `$badfilter`, regex
  filters, `##^responseheader()` and strict blocking (warning page for blocked
  sites, with a link past tracking redirects).
- **Dynamic filtering** (uBO's "advanced user" mode): block/allow/noop rules by
  request type or by hostname, for all sites or per site, from a matrix in the
  popup; temporary until saved, like uBO. "My rules" in the dashboard edits them
  as text (`* * 3p-script block`, `example.com * 3p-script noop`, ...).
  Dynamic URL filtering too: block/allow rules for a URL prefix, created from
  the logger (click a request) or written in "My rules".
- **Cosmetic filtering**: generic and site-specific element hiding injected as
  user stylesheets (pages can't override them), `:style()`, and all procedural
  operators (`:has-text()`, `:upward()`, `:matches-css()`, `:xpath()`,
  `:remove()`, `:remove-attr()`, ...).
- **Scriptlets**: about 100 uBO-compatible scriptlets (`set-constant`, `json-prune`,
  `json-edit` with uBO-flavored JSONPath, `trusted-replace-fetch-response`, ...),
  injected in the page's main world at document start.
- **YouTube**: video (pre-roll and mid-roll), feed, search and Shorts ads are
  removed from YouTube's data by the lists' scriptlets, also on YouTube Music,
  embedded players and the mobile site; a fallback skips anything that slips
  through and removes the anti-adblock dialog.
- **Twitch**: ads are blocked inside the player's worker, and the player's ad
  overlay never shows.
  - Streams open as a playback session which Twitch serves without ads
    (checked before use): no pre-roll.
  - During a mid-roll, the ad segments are replaced with the live stream from
    an ad-free session, matched by timestamp, when one exists.
  - Commercial breaks run by the streamer reach every live session, for
    every client and platform (tested: 192 variants during real breaks). But
    the broadcast's recording (its VOD), which Twitch updates within seconds
    and which has no ads, goes on: during a break, AdBlocker shows the stream
    from the recording, about 15 s behind live, then the live stream again.
    No proxy and no third party: only Twitch's own servers. A few seconds of
    "the stream continues in a few seconds" while the recording catches up;
    at the end of the break the player jumps back to live (skipping those
    seconds). Verified during real breaks: while live viewers got an
    American Express ad, the recording had the streamer's game.
  - A watchdog nudges a stuck player (pause/play) and, should Twitch's
    player show its "network error ... Reload Player" screen, clicks that
    reload for you.
  - Channels which keep no recordings (or keep them for subscribers only),
    and channels which stream in fMP4 (some of the biggest: 2 of the top 5
    on 2026-12-18; the filler then comes in fMP4 too): a black, silent
    picture and a countdown instead of the ad; the stream resumes by itself
    after the break.
  - Optional (Settings → Twitch, off by default): a proxy in a country where
    Twitch runs no ads keeps the *live* stream playing during breaks (your
    own, or TTV LOL PRO's public proxy). Only Twitch's video playlist
    requests use it (encrypted: the proxy sees that you use Twitch, not what
    you watch); a proxy which hangs or answers slowly is paused for 10
    minutes (breaks then use the recording).
- **Privacy**: block CSP reports, disable prefetching, hyperlink auditing and
  WebRTC local IP leaks (Settings).
- **Filter lists**: enable/disable the built-in lists, or import any list by
  URL (updated daily, untrusted as in uBO).
- **Tools**: toolbar popup with per-site switches, element picker, element
  zapper, request logger (shows which filter or rule matched), dashboard with
  filter lists, "My filters", "My rules", trusted sites, backup/restore and
  cloud storage (Chrome Sync).

## Compared with uBlock Origin

| uBlock Origin feature | AdBlocker |
|---|---|
| Default filter lists (uBO filters, EasyList, EasyPrivacy, Peter Lowe, URLhaus) and optional lists (AdGuard, annoyances, regional) | Yes |
| Import lists by URL, automatic list updates | Yes (daily) |
| Static network filtering: all options, redirects to surrogates, `$removeparam`, `$csp`, `$header`, `$urlskip`, `$popup`/`$popunder`, `$badfilter`, strict blocking | Yes, except what uBO itself only supports on Firefox |
| Cosmetic filtering incl. procedural operators, `:style()`, `:remove()`, specific-generic | Yes |
| Scriptlets incl. trusted scriptlets | Yes (about 100) |
| Dynamic filtering (popup matrix, My rules, noop), dynamic URL filtering | Yes |
| Per-site switches (pop-ups, large media, remote fonts, cosmetic filtering, JavaScript) | Yes |
| Element picker, element zapper, logger | Yes |
| Trusted sites, backup/restore, cloud storage, privacy settings | Yes |
| YouTube video ads | Same as uBO (same filters and scriptlets) |
| Twitch ads | uBO shows them; AdBlocker blocks them, and shows the stream during commercial breaks (from the broadcast's recording, no proxy) |

Measured by this project in December 2026; sites, YouTube and Twitch change, so
results will too (`tools/e2e/compare-ubo.mjs`, `yt-repeat.mjs`,
`yt-spa.mjs`, `twitch-soak.mjs`), classic uBO 1.77.4 (MV2, Chrome 137) and
uBO Lite 2026.1214 (Chrome 160):

| | No blocker | AdBlocker | uBO (classic) | uBO Lite |
|---|---|---|---|---|
| 70 news/tech/sports/recipe sites: requests reaching ad/tracking servers | 15,367 | 26 | 27 | 19 (first 30 sites) |
| 70 sites: visible ad frames / ad containers | 161 / 219 | 1 / 0 | 1 / 0 | 1 / 18 (first 30 sites) |
| 120 sites, second run (AdBlocker and uBO at the same time): requests reaching ad/tracking servers | — | 36 | 35 | — |
| 120 sites: identical results / AdBlocker better / uBO better | — | 116 / 1 / 3 | | — |
| adblock-tester.com | 70 points | 96 points | 96 points | 91 points |
| 60 other sites (release build, uBO's lists updated): requests reaching ad/tracking servers | 11,757 | 9 | 9 | — |
| 60 other sites: ad frames / ad containers | 127 / 166 | 0 / 19 (3 sites) | 0 / 19 (3 sites) | — |
| 60 other sites: identical results | — | 56 of the 56 sites both loaded (4 did not load with uBO) | | — |
| YouTube, 40 fresh video loads, uBO with updated lists: ads shown / not started after 15 s | — | 0 / 15 | 0 / 19 | — |
| 60 more sites (second run): requests reaching ad/tracking servers / ad frames / ad containers | 11,387 / 136 / 180 | 15 / 0 / 0 | 15 / 0 / 0 | — |
| YouTube, 40 more fresh video loads (second run): ads shown / not started after 15 s | — | 0 / 17 | 0 / 24 | — |
| YouTube, 20 fresh video loads: ads shown | 4 (of 16 loads) | 0 | 0 | 0 |
| YouTube, 40 fresh video loads (second run): ads shown | — | 0 | 7 (lists as shipped) | — |
| YouTube, in-app navigation: ads shown | — | 0 of 8 | — | 0 of 8 |
| Twitch, same channel and break at the same time: seconds of ads shown | 46 | 0 | — | 46 |
| Twitch with the optional proxy (TTV LOL PRO's public proxy), 11 channels, 190 channel-minutes, same breaks at the same time | 1,238 s of ads | 0 s of ads, stream shown, no player restarts | — | — |
| Twitch, release build, 3 channels incl. an fMP4 one x 45 min, same breaks at the same time | 556 s of ads, longest stall 18 s | 0 s of ads, longest stall 8 s, no player restarts | — | — |
| Twitch, second run, 4 channels x 60 min | 1,280 s of ads | 0 s of ads (stream shown for 1,034 of 1,250 s of breaks on one channel) | — | — |

Twitch commercial breaks filled from the broadcast's recording (no proxy),
measured on real breaks with the Twitch module's own code fed like the player
(`tools/e2e/twitch-breaks-node.mjs`, 7 channels x 40 min): 15 breaks, 0 ad segments let through, every
recording chunk decoded and continuous, each break starting with a short
catch-up (10-23 s behind live), then the stream until the break's end.

In the real Twitch player (release 1.0.0, `twitch-soak.mjs --baseline`, the same
streams with and without AdBlocker): 4 channels x 30 min, 820 s of ads without a
blocker, 0 s with AdBlocker, as much stream played (5,391 s vs 5,343 s), no
player restarts; during one 3-minute commercial break, the stream shown
for 156 of 182 s (the rest: the catch-up screen), longest stall 6 s.

Adblock Plus 4.56.0 (Chrome Web Store, default settings), same method:

| | No blocker | AdBlocker | Adblock Plus |
|---|---|---|---|
| Twitch, 3 channels x 40 min, same breaks at the same time: seconds of ads shown | 262 | 0 | 46 |
| Twitch, same runs: seconds of stream played | 6,962 | 7,132 | 2,338 (stuck after ~25 s on 2 of 3 channels) |
| YouTube, 40 fresh video loads: ads shown / videos not started after 15 s | — | 0 / 10 | 0 / 26 |

Benchmarks against uBO are in `tools/e2e/compare-ubo.mjs` (see Testing).

## Updating the filter lists

Chrome extensions can't replace their blocking rules at runtime, so updates
rebuild the installed copy in place:

- **Windows installer**: the daily task (if chosen at setup), or Start menu >
  Update AdBlocker filter lists.
- **By hand** (`release\AdBlocker`): run `update-lists.cmd`.
- **Automatically, once a day**: run
  `powershell -ExecutionPolicy Bypass -File tools\auto-update.ps1 -Install` once
  (`-Uninstall` removes it). This registers a low-priority Windows scheduled
  task which runs `node tools\update.mjs --background` on `release\AdBlocker`.

AdBlocker notices the new build and reloads itself, at the next browser start
or when the computer is idle, so nothing you are doing is interrupted. Settings,
your filters and your rules are kept. Downloaded lists are cached in
`.cache\lists` for 24 hours.

## Using it

- **Popup**: the big button turns filtering off/on for the current site
  ("trusted sites"). The switches below it apply to the current site only.
- **Dynamic filtering**: enable "I am an advanced user" in Settings. The popup
  then shows a matrix (rows: request types, then every hostname the page
  contacted; columns: all sites / this site). Click a cell to block, allow,
  no-op or clear; **Save** makes the changes permanent.
- **Block element** (popup, context menu, or `Alt+Shift+B`): pick an element,
  choose or edit the suggested filter, click **Create**. Filters go to "My
  filters".
- **My filters** (dashboard): any uBlock Origin filter, one per line. Scriptlet
  filters (`example.com##+js(...)`) work best with **Allow user scripts**
  enabled (dashboard → Settings → Custom scriptlets).
- **Logger**: shows every request of a tab, whether it was blocked/redirected,
  and the filter or rule responsible. Click a request to block or allow its
  URL (on that site or everywhere).
- **Twitch proxy** (optional, off by default; Settings → Twitch):
  `https://host:port`, `socks5://user:password@host:port`, ... or TTV LOL
  PRO's public proxy. Only Twitch's video playlist requests use it
  (encrypted: the proxy sees the Twitch hostnames, not the channel), falling
  back to a direct connection if it fails or hangs.

## How it works

```
tools/build.mjs            download + preprocess lists, compile, write dist/
tools/update.mjs           rebuild and update dist/ in place
src/core/                  filter parser and compilers (shared build/runtime)
src/background/            service worker: rulesets, dynamic filtering,
                           cosmetics, scriptlets, popups, stats, logger
src/content/               cosmetic content script, element picker, zapper
src/scriptlets/            scriptlet library (bundled at build time)
src/platform/              YouTube and Twitch modules (page main world)
src/ui/                    popup, dashboard, logger, blocked-site page
assets/                    built-in filter list, Twitch filler segment
```

- Network filters become static DNR rulesets, one per filter list. Hostname
  filters with identical options are merged, so Peter Lowe's list is a single
  rule.
- Dynamic filtering rules are compiled to DNR rules with uBO's precedence (more
  specific hostname, then type, then source); `noop` rules are subtracted from
  the less specific rules they override, so filter lists keep deciding there.
- Cosmetic data is sharded by registrable domain; the service worker loads the
  one or two shards a page needs and injects CSS at navigation commit.
- Scriptlets are bundled per list and hostname bucket. A site's bundles are
  registered as document-start content scripts when a navigation to it starts,
  so Chrome only matches patterns for sites you actually visit.

## Building

Requirements: Node.js 18 or later (no packages needed to build; `npm install`
gets Puppeteer for the browser tests).

`node tools/release.mjs` downloads the filter lists and builds the extension into
`release\AdBlocker`, plus `release\AdBlocker-<version>.zip`. Load that folder in
`chrome://extensions`. `dist\` is the development build used by the tests.

The extension ID (`jafchnbndojndcjnnibllchljaoppcph`) is fixed by the public
`key` in `src\manifest.json`. A fork should use a key of its own.

### Windows installer

`node tools/package-installer.mjs` (after `node tools/release.mjs`) builds
`release\AdBlocker-Setup-<version>.exe` (about 54 MB; needs cargo and
PowerShell 7). It installs for the current user, without administrator rights,
into `%LOCALAPPDATA%\Programs\AdBlocker`:

- `extension\`: the extension, which Chrome loads from there;
- `updater\` and `runtime\` (Node.js and its license): what rebuilds the
  extension with fresh filter lists;
- `AdBlocker.exe`: the Start menu entries (Add AdBlocker to Chrome, Update
  AdBlocker filter lists, Uninstall AdBlocker) and the uninstaller in Windows
  Settings > Apps.

Setup offers a daily list update: a scheduled task of the user ("AdBlocker
filter lists") at idle CPU and I/O priority. Chrome lets only the user add an
extension that isn't from the Chrome Web Store, so setup then opens
`add-to-chrome.html` in Chrome: the steps, with copy buttons. A newer setup
updates the installed copy in place, and Chrome picks it up by itself. Each run
logs a line in `%TEMP%\AdBlocker-setup.log`; list updates log in
`updater\update.log`.

## Testing

Test browsers are started through `tools/e2e/chrome.mjs` only (never
`puppeteer.launch()` directly): Chrome checks whether the Windows password is
blank by signing in with an empty one unless its profile holds the previous
result, and throwaway test profiles made every test browser log a failed
sign-in (enough of them lock the account). The helper seeds each profile with
that result, and turns off the "Search with Chromium" Start Menu shortcut of
Chrome for Testing. `node tools/e2e/launch-check.mjs` checks one launch.

```
npm test                  unit tests (parser, compilers, dynamic filtering, Twitch playlists)
npm run test:scriptlets   scriptlet behavior in a real browser
npm run test:e2e          extension end-to-end tests (local pages)
npm run test:live         YouTube and Twitch on the live sites
node tools/e2e/features.mjs   dynamic filtering, $header, $urlskip, $popunder, $top, $ipaddress,
                              imported lists, cloud storage
node tools/e2e/app-update.mjs the new-version check and notice, and the installer's steps page
node tools/e2e/selfupdate.mjs the extension reloads itself onto a rebuilt dist/
pwsh tools/e2e/installer-ui.ps1      the installer's messages and flows, in a test folder, on a hidden desktop
pwsh tools/e2e/installer-system.ps1  a real install (Start menu, Settings entry, the daily task run once),
                                     then its uninstall; refuses to run over an installed AdBlocker
```

Comparisons on the live sites:

```
node tools/e2e/compare-ubo.mjs --ubo=<unpacked uBO Lite>   20 news sites: none / AdBlocker / uBO Lite
node tools/e2e/yt-compare.mjs                              YouTube with and without the extension
node tools/e2e/yt-repeat.mjs [--runs=6] [--no-ext | --ext=<other extension>]
node tools/e2e/twitch-soak.mjs [--minutes=15] [--count=4]  several live channels at once
node tools/e2e/twitch-probe.mjs [--channel=name] [--simulate=20 [--simulate-length=30] [--no-recording] [--shots=dir]]
node tools/e2e/twitch-soak.mjs --compare=<uBO Lite folder> [--channels=a,b]   same channels at once: none / AdBlocker / uBO Lite
node tools/e2e/twitch-proxy.mjs                            the optional proxy (with a local test proxy)
node tools/e2e/twitch-breaks-node.mjs --channels=a,b   [--minutes=30]   real breaks without a browser: the
                                                           Twitch worker code in Node, fed like the player
```

`--simulate` makes the extension treat 30 s of a live stream as an ad break, to
test the recording, filler and backup paths on demand. Set
`localStorage.adblockerDebug = '1'` on twitch.tv to see the Twitch module's
decisions in the page console.

## Limitations

- Like uBlock Origin on Chrome: HTML filtering (`##^`), `$replace` and `$cname`
  are Firefox-only features, and `$ipaddress` only matches URLs which use an IP
  address. `$strict1p`/`$strict3p` are approximated by `$1p`/`$3p`.
- Generic `$redirect-rule` filters (redirect only if blocked elsewhere) can't be
  expressed in DNR and are skipped.
- Twitch: during a commercial break run by the streamer, no live session has
  the picture (unless Twitch Turbo/subscription): the stream comes from the
  broadcast's recording, about 15 s late, and the viewer misses those
  seconds at the end of the break. Channels without public recordings, or
  which stream in fMP4, show a countdown instead (or the live stream, with
  the optional proxy).

## License

GNU General Public License, version 3 or later: see [LICENSE](LICENSE).

The scriptlets, several surrogate resources and parts of the cosmetic filtering
are derived from [uBlock Origin](https://github.com/gorhill/uBlock), Copyright
(C) Raymond Hill. AdBlocker is not affiliated with uBlock Origin, YouTube,
Twitch or Google. Credits and the licenses of the filter lists are in
[THIRD-PARTY.md](THIRD-PARTY.md).
