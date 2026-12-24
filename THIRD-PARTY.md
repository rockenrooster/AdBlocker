# Third-party work

AdBlocker is free software under the GNU General Public License, version 3 or
(at your option) any later version: see `LICENSE`.

## uBlock Origin

Copyright (C) 2014-present Raymond Hill, <https://github.com/gorhill/uBlock>,
GPL-3.0-or-later.

These parts are derived from uBlock Origin and were modified for this project
in 2026: the scriptlets and their helpers (`src/scriptlets/`), several
surrogate resources (`src/web_accessible_resources/`) and parts of the cosmetic
filtering content script (`src/content/cosmetic.js`).

AdBlocker is not affiliated with or endorsed by uBlock Origin.

## Filter lists

The source code has none of these lists: the build downloads them. The
packages on the releases page contain them, converted to Chrome's rule format.

| Lists | License |
|---|---|
| uBlock filters (uAssets) | GPL-3.0 |
| EasyList, EasyPrivacy, EasyList Germany / Italy / Spanish / China | [GPL-3.0-or-later or CC BY-SA 3.0-or-later](https://easylist.to/pages/licence.html) |
| EasyList Cookie Notices and Annoyances (Fanboy) | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) |
| AdGuard filters | GPL-3.0 |
| RU AdList | published by the EasyList project; its repository states no separate license |
| Peter Lowe's Ad and tracking server list | [McRae GPL](https://pgl.yoyo.org/license/) (no commercial use) |
| Online Malicious URL Blocklist | CC0 / MIT |
| Public Suffix List | MPL-2.0 |

Their addresses are in `tools/lists.config.mjs`.

## In the Windows installer

- Node.js, unmodified: its license is in `runtime\LICENSE`.
- Rust libraries: their licenses are in `licenses\rust-libraries.txt`.

## Ideas

The Twitch module's way of finding the player and of asking for ad-free
sessions follows what [TwitchAdSolutions](https://github.com/pixeltris/TwitchAdSolutions)
(vaft) showed to work, and the optional proxy follows
[TTV LOL PRO](https://github.com/younesaassila/ttv-lol-pro), whose public proxy
can be used if you turn it on. The code is this project's own.
