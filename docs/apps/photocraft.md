<!--
  - SPDX-FileCopyrightText: 2026 The nextcloud-craftsuite-layer contributors
  - SPDX-License-Identifier: AGPL-3.0-or-later
-->
# PhotoCraft

| | |
|---|---|
| Upstream | [github.com/storytold/photocraft](https://github.com/storytold/photocraft) |
| Adapter | [`translators/photocraft.js`](../../translators/photocraft.js) |
| Tested version | `tested` in [`apps.json`](../../apps.json) (0.8.2 when this page was last checked) |
| Tests | [`tests/e2e/specs/photocraft.spec.ts`](../../tests/e2e/specs/photocraft.spec.ts) (Chromium and WebKit, see [Tests](#tests)) |

This page records what the PhotoCraft web build does in the browser, as far as the translator
depends on it, and how the adapter follows from it. The facts were checked against the 0.8.2
source and web build; source references are to the `v0.8.2` tag. Upstream may change any of
them; the daily canary run (see [development.md](../development.md#continuous-integration)) is
there to notice.

## What the web build does

**Startup**

- The loader is Trunk's inline module script in `index.html`. It imports
  `photocraft-web-<hash>.js`, awaits the `.wasm` module and then dispatches
  `TrunkApplicationStarted` (`index.html:16` of the web build).
- Only then does the app start: it first loads its brush presets from IndexedDB
  (`photocraft.presets`) and waits up to 10 s for them (`apps/photocraft-web/src/web.rs:64-73`,
  `indexed_presets.rs:13`). After that, eframe starts and registers its drop listener on
  `canvas#photocraft_canvas` (`web.rs:25`, `75-103`). Normally the gap is 0.1 to 0.2 s; with a
  storage that never answers it was 10.2 s.
- Since 0.17.0 the loader starts a small boot module (`photocraft-web-boot-<hash>.js`, about
  100 KB of `.wasm`) and dispatches `TrunkApplicationStarted` once that runs. The boot module
  then downloads the app itself (`app/parts.txt` names its parts, 14.8 MB in 0.22.0, already
  compressed) and starts it from `app/photocraft-web.js`; the preset storage and the drop target
  come after that. On a throttled line (Chromium, 0.22.0) the drop target came 0.4 s after the
  start at 1000 Mbit/s, 2.7 s at 50, 7.7 s at 16 and 15.0 s at 8 Mbit/s.
- The release lacks the snippet that `app/photocraft-web.js` imports
  (`./snippets/eframe-<hash>/inline0.js`, relative to `app/`); it has the same file only at its
  root, for the boot module. Without it the app never starts and the page stays at "Loading
  PhotoCraft…" ([storytold/photocraft#10017](https://github.com/storytold/photocraft/issues/10017),
  0.17.0 to 0.22.0 at least). `inject-translator.sh` copies it to `app/snippets/`
  ([hosting.md](../hosting.md#snippets-a-release-lacks)), and the test server serves it from there.
- It renders with WebGPU and falls back to WebGL2 on its own (`HOSTING.md` of the web build). In
  headless Chromium and in WebKit the tests run on WebGL2.

**Opening**

- It takes dropped files on its canvas through eframe. The drop handler does not check
  `isTrusted`, so the translator's simulated drop works like a user's drop; the core's default
  drop target fits.
- On the web, up to 0.9.0 every dropped file opens as a new document tab, also while a document
  is open: the web shell takes the dropped files, reads them asynchronously and opens each one
  (`web.rs:287-300`, `crates/ui-egui/src/lib.rs:1592-1598`). Since 0.10.0 it decides by where the
  drop lands, as on the desktop: on the active document's canvas the files are placed into that
  document as smart object layers, on the tab strip, the menu bar or the panels they open as tabs
  (v0.10.0 `web.rs` `listen_drag`, `crates/ui-egui/src/file_open.rs` `drop_target`). For that the
  web shell adds its own `dragover` and `drop` listeners on the same canvas, just before eframe's
  and in the same task, so the core's drop target stays the canvas. The core drops the host's
  file on the middle of the canvas while no document is open, so it always opens as a document; a
  host that sent a second file into the same frame would get it placed into the first.
- The document's name is the file name, unchanged. The file has no path on the web
  (`lib.rs:1136`: "a bare name isn't a location to save back to").
- The decoder is chosen by content, with routes by name only for `.pcraft`, Affinity, OpenRaster
  (`.ora`, new in 0.7.0), Krita (`.kra`, new in 0.8.0), `.pdn` and `.svg`, where an `.svg` or
  `.kra` name does not win over bytes of a known raster format (`crates/io/src/lib.rs:253-303`,
  `crates/codecs/src/format.rs:234-287`). The MIME type the host sends does not matter. Brush,
  gradient and swatch files go to the preset libraries and open no document
  (`crates/ui-egui/src/preset_files_ui.rs:16`); see [File types](#file-types).
- Files also reach the app from the user: a drop from the desktop, and File > Open (Ctrl+O), a
  file picker (`<input type=file>` through rfd) that since 0.7.0 takes several files at once and
  since 0.8.0 opens them in name order (`web.rs:355-379`, `file_dialog.rs:210`, `220-227`). Each
  file opens as another tab.
- There is no JavaScript-visible signal that a file was opened or could not be opened. Two
  prompts can appear on open: the embedded-profile mismatch prompt (on by default, for images
  with an ICC profile other than the working space) and the Camera Raw dialog for raw files
  (`lib.rs:1144-1156`). The host only gets `delivered`.

**Saving and downloads**

- Every download goes through one helper: a `Blob` typed by the extension
  (`image/vnd.adobe.photoshop` for `.psd`, `image/png`, ... else `application/octet-stream`),
  `URL.createObjectURL`, an `<a download>` (hidden, appended to the body), `click()`, removal; the
  object URL is revoked after 10 s (`web.rs:408-445`). No File System Access API.
- Save and Save As show no dialog on the web: the suggested name becomes the download name
  (`web.rs:382-386`). Because the document has no path, Save goes through Save As, which suggests
  the document's name with the extension replaced by `.psd`, or `.pcraft` for a `.pdn`
  (`lib.rs:1218-1236`), and lowercases the extension (`crates/ui-egui/src/file_dialog.rs:132-178`,
  preference on by default, `crates/engine/src/prefs.rs:537`). So `photo.png` and `Photo.PSD`
  save as `photo.psd` and `Photo.psd`; only a PSD opened under a lowercase `.psd` name comes back
  under its own name. Since 0.8.0 Save keeps a JPEG's quality and a WebP's encoding when it writes
  that format (`lib.rs:1307-1322`), which on the web, without a path, never happens.
- A save writes the whole file (PSD version 1; PSB version 2 under the `.psd` name above
  30000 px or 2 GB, `crates/io/src/psd_export.rs:1366-1368`). There is no incremental update.
- After a save, the document takes the saved name as its name and path
  (`crates/engine/src/file_cmds.rs:138-146`), and later saves write that name again: since 0.7.0
  File > Save writes such a layered path in place without going through Save As
  (`crates/ui-egui/src/menus.rs:298-308`, `lib.rs:1260`), which on the web is the same download
  under the same name.
- PhotoCraft then marks the document saved and shows "Saved <name>", without knowing whether the
  host stored it.
- Since 0.25.0 Save works as in Photoshop: it writes nothing while the document is unchanged, and
  a document with only its background layer it writes in the format it was opened from, under
  its own name (`photo.png` saves as `photo.png`, a flattened PNG). Only a document with layers
  (or a PSD) is saved as `<stem>.psd`, as before. The flattened `photo.png` cannot be told from
  Quick Export as PNG, which has the same name and kind of bytes, so the adapter keeps it a new
  file: it never replaces the opened PNG. Add a layer (or use Save As after one) to get the
  document `photo.psd` next to it.
- Other downloads keep the stem, so a flat export can have the opened file's own name:

| Download | Name | Kind |
|---|---|---|
| Save (Ctrl+S), Save As (Ctrl+Shift+S) | `<stem>.psd` (`<stem>.pcraft` for a `.pdn`), full rewrite; since 0.25.0 a document with only a background layer as `<name>` in its opened format | `document` when the adapter's rules hold, see below; the flat save of 0.25.0 `export` |
| File > Export > Quick Export as PNG | `<stem>.png`, flattened | `export` |
| File > Export > Export As (Ctrl+Alt+Shift+W) | `<stem>.png`, `.jpg`, `.webp`, `.tif` or `.tga` | `export` |
| Layer > Quick Export as PNG | `<layer name>.png`; since 0.8.0 with several layers selected one PNG each, the first `<document name>.png` (`photo.psd.png`), the others `<document name>-<n>-<layer name>.png` (`crates/ui-egui/src/export_dialog.rs:76-108`, `118-146`) | `export` |
| Layer > Export As with several layers selected (since 0.8.0) | one file each in the dialog's format (PNG, JPG, WebP, TIFF or TGA, `export_dialog.rs:14`): the first `<stem>.<ext>`, the others `<stem>-<n>-<layer name>.<ext>` (`export_dialog.rs:386-414`) | `export` |
| Layer > Smart Objects > Export Contents (since 0.7.0) | the file name stored with the smart object, extension lower case: `<layer name>.pcraft` for one made in PhotoCraft, else the name its PSD recorded (`crates/ui-egui/src/view_cmds.rs:1377-1391`) | `export`, unless it is the saved name, see [Known gaps](#known-gaps) |
| Save for Web (Legacy) | `<stem with _ for other characters>.gif`, `.png`, `.jpg`, `.wbmp`, or `.html` with images | `export` |
| Swatch, preset, contour (since 0.8.0), measurement exports | `Swatches.<ext>`, `Presets.pcpresets`, `<contour name>.shc` (`crates/ui-egui/src/layer_style/contour.rs:388`), `Measurements.csv` | `export` |

`<stem>` is the document's name without its extension. Save a Copy, Print, Revert, Place and
Package are disabled on the web and download nothing. None of the downloads 0.8.0 added is a
Photoshop file.

**Links**

- Help items and the About dialog's link row open in a new tab
  (`crates/ui-egui/src/links.rs:24-32`): on the web, without a platform service, through
  `ctx.open_url` with a new tab, which eframe opens with `window.open` and target `_blank`
  (eframe `src/web/mod.rs:351-358`).
- From 0.7.0 to 0.23 the names on About > Contributors open the same way
  (`crates/ui-egui/src/credits.rs:330-339`). Since 0.24.0 the About dialog comes from the craft
  framework (`credits.rs`, `HostedAbout`): its link row still opens through `links.rs`, the names
  on its Contributors tab open nothing. Up to 0.6.0 they were egui hyperlinks, which eframe
  opens with target `_self`; in a frame that would replace the editor, so the translator opens
  such links in a new window. PhotoCraft 0.8.2 has no link with `_self` left; the core's link
  checks (schemes, `noopener` for other origins) still apply to all of them.

**Unsaved changes**

- The app registers a `beforeunload` handler that asks before the page is left while a document
  has unsaved changes (`web.rs:146-159`, refreshed every frame at `web.rs:249`). A host could use
  it as a signal; the protocol has none yet. There is no autosave or recovery on the web: the
  desktop's crash-recovery autosave is a service (`crates/ui-egui/src/lib.rs:419-425`) that the
  web shell does not set (`web.rs:331-399`).

## How the adapter classifies

The adapter tells the core the name PhotoCraft saves an opened file under (`savedName`): the
opened name with its last extension replaced by `.psd`, or `.pcraft` for a `.pdn`, the extension
lower case. The core then passes downloads under the opened name or under that saved name to the
adapter. The adapter returns `document` only if all of these hold:

- the download's name is the saved name, and it ends in `.psd` or `.psb`;
- its stem is not a name PhotoCraft gives new documents (see below);
- the bytes are a Photoshop file: `8BPS`, version 1 or 2;
- no file that PhotoCraft would save under the same name reached the app from elsewhere in this
  frame (a user's own drop, a trusted `drop` event, or File > Open), and no `.pcraft` or template
  did.

Otherwise `export`.

Why:

- **The saved name, not the opened name.** PhotoCraft saves a `photo.png` as `photo.psd`. That
  save is the document, with the `openId` of the open; the Nextcloud editor stores the first one
  as a new file next to `photo.png` and replaces that file with every later save (see
  [protocol.md](../protocol.md#what-the-host-must-do)). The PNG itself is never replaced, which is
  also PhotoCraft's own rule: a flat file is never flattened over the original
  (`file_cmds.rs:153-154`).
- **The PSD check.** A save is a full rewrite, so PdfCraft's prefix check does not apply. Under
  the opened name or the saved name, PhotoCraft also downloads flat exports: Quick Export as PNG
  of an opened `photo.png` downloads `photo.png`, a flattened copy. Only a Photoshop file can be
  a save.
- **New documents.** File > New names a document `Untitled-1` (the New dialog's default,
  `crates/ui-egui/src/state.rs:1360-1363`; since 0.8.0 its name field shows the translation,
  `Unbenannt-1` in German, which becomes the name only when the user edits the field,
  `new_doc_ui.rs:548-554`), New from Clipboard and Select and Mask's Output To New Document
  (since 0.8.0) `Untitled` (`crates/engine/src/edit_cmds.rs:406`, `smartselect_cmds.rs:327`), a
  template the first free `Untitled-N` with the translated base (`Unbenannt-1` in German,
  `crates/ui-egui/src/file_open.rs:77-84`), Photomerge and Merge to HDR `Untitled_Panorama<n>` and
  `Untitled_HDR<n>` (`crates/engine/src/photo_cmds.rs:494`, `792`). Each saves as `<name>.psd`
  without a dialog. With a file of the same stem open (`Untitled-1.png`, or `Untitled-1.psd`, also
  Photoshop's default name), that is the opened file's saved name, and a PSD carries nothing that
  tells two documents apart. So a save whose stem is one of these names, in English or in one of
  the 19 translations of "Untitled" in PhotoCraft's catalogs (`crates/ui-egui/src/i18n/*.tsv`;
  0.8.0 added Hungarian `Névtelen`, Turkish `İsimsiz` and Vietnamese `Chưa đặt tên`), is never
  the document: a new document never replaces the opened file, at the price that a file named
  like one is never saved back (see [Known gaps](#known-gaps)).
- **Files from elsewhere.** PhotoCraft saves most documents as `<stem>.psd`, also a file the user
  dropped from the desktop or opened with File > Open. One with the opened file's stem would come
  back under the saved name, as a valid PSD, with other content. The adapter watches the `files`
  getters of `DataTransfer` (only during a trusted `drop`) and of `<input type=file>`, which is
  how PhotoCraft 0.8.2 reads such files (File > Open with several files too), and records the
  stems of the names PhotoCraft would save them under, cleaned up as the core cleans every save
  name (`.photo.png` saves as `.photo.psd`, which arrives as `photo.psd`). A `.pcraft` saves under
  the name stored inside it and a template (`.psdt`) opens as `Untitled-N`, so their save names
  do not follow from their file names: after one of them (a `.pcraft` also by its content, a zip),
  no save is the document any more. An OpenRaster file (`.ora`, since 0.7.0) and a Krita file
  (`.kra`, since 0.8.0) are zips too and count the same way, although they save as `<stem>.psd`:
  the adapter does not tell the kinds of zip apart, which errs on the side of new files. Preset
  files (`.abr`, `.grd`, `.aco`, `.ase`, `.kys`, `.psp`, `.pcpresets`), which the same file
  picker loads and which open no document, do not count, and neither does the translator's own
  drop, which is synthetic (`isTrusted` false). A file dropped on the open document's canvas,
  which since 0.10.0 becomes a layer of that document, counts as well: the adapter cannot tell
  where a drop landed, so after a same-stemmed one the document's own saves become new files.
- **A later drop target.** The adapter sets `dropTargetTimeout` to 15 s: PhotoCraft registers its
  drop target only after its preset storage answered or 10 s passed. With the core's default of
  3 s, a slow storage would first report `the app registered no drop target` to the host, and
  then the file would open anyway. Since 0.17.0 the app's download comes in between as well
  (see [Startup](#what-the-web-build-does)), so from that version (or with no
  `data-app-version`) the adapter waits as long as the startup timeout: `data-startup-timeout`,
  else 60 s, at least 15 s. A `data-drop-target-timeout` on the script tag still wins.

## File types

What PhotoCraft opens from a drop, by the routing above:

| Files | What happens |
|---|---|
| `psd`, `psb` | Opens with layers. Saves back under a lowercase `.psd` name (a `.psb` as `<stem>.psd`). |
| `png`, `jpg`, `jpeg`, `webp`, `gif`, `bmp`, `tif`, `tiff`, `tga`, `ico` | Opens flat. Save writes `<stem>.psd` next to it (since 0.25.0 only once the document has layers; before that a flat copy under its own name, kept as a new file); Export As replaces nothing. |
| `heic`, `heif`, `hif` | Opens flat (the web build has the `heif` feature, `apps/photocraft-web/index.html:7`). Saves as `<stem>.psd`. |
| `qoi`, `exr`, `hdr`, `pbm`, `pgm`, `ppm`, `pam`, `pfm`, and since 0.8.0 `fits`, `fit`, `fts` (`crates/codecs/src/format.rs:156`) | Open flat. Rarely edited in Nextcloud. |
| `dng`, `cr2`, `cr3`, `nef`, `nrw`, `arw`, `pef`, `orf`, `rw2`, `raf` | Opens the Camera Raw dialog first. |
| `pcraft` | PhotoCraft's own format. It keeps the document name stored inside it (`crates/format/src/convert.rs:224`), so Save writes `<stored name's stem>.psd`; the web build cannot write `.pcraft` back except from a `.pdn`. |
| `ora` (OpenRaster, since 0.7.0) | Opens with layers (`crates/io/src/lib.rs:273-275`). Save writes `<stem>.psd`. A zip: one opened from the user's disk makes every later save an export, see above. |
| `kra` (Krita, since 0.8.0) | Opens its merged image flat, without the layers (`crates/io/src/lib.rs:276-280`); not in File > Open's list, but a drop opens it. Save writes `<stem>.psd`. A zip like `ora`. |
| `pdn` (Paint.NET) | Opens with layers. Save writes `<stem>.pcraft`, which the adapter never takes for the document: every save is a new file. |
| `afphoto`, `afdesign`, `afpub`, `af` (Affinity) | Opens read-only as a source; Save writes `<stem>.psd`. |
| `svg`, `svgz` | Opens as shape layers. VectorCraft's type. |
| `psdt` | A template: opens as `Untitled-N`, so its save is never the document; one opened from the user's disk makes every later save an export. |
| `abr`, `grd`, `aco`, `ase`, `kys`, `psp` | Brushes, gradients, swatches: go to the preset libraries, no document. |

The full list of what File > Open offers is `OPEN_EXTS` in `web.rs:19-23`. Only `psd` and `png`
are opened by the spec; `jpg` and `webp` were checked with the 0.6.0 build in an earlier probe.
The rest follows from the source.

The Nextcloud app (`CraftApps::APPS` in `craftsuite_layer/lib/Service/CraftApps.php`) offers
PhotoCraft for `psd`, `psb`, `pcraft`, `tga`, `png`, `jpg`, `jpeg`, `webp`, `gif`, `bmp`, `tif`,
`tiff`, `ico`, `heic` and `heif`, and makes it the default action in Files only for `psd`, `psb`,
`pcraft` and `tga`, which no common Nextcloud app opens; the Viewer opens `png`, `jpeg`, `gif`,
`bmp`, `webp` and `ico`, and `heic`, `heif` and `tiff` when their preview providers are enabled.
An administrator can make PhotoCraft the default app ([nextcloud-app.md](../nextcloud-app.md#configuring)):
then a click opens all these pictures in PhotoCraft instead of the Viewer. The app matches by
extension, so types without a Nextcloud MIME type of their own (`psb`,
`pcraft`: `application/octet-stream`) need no mapping for that; for the PhotoCraft icon in Files
it registers `application/x-photoshop` for `psb` and `application/x-photocraft` for `pcraft`
([nextcloud-app.md](../nextcloud-app.md#file-type-icons)). Left out on purpose: `pdn` (every save
becomes another new `.pcraft` file, see [Known gaps](#known-gaps)), the Affinity types (read-only
import, untested), `svg` (VectorCraft), the raw types (the Camera Raw dialog needs the pointer,
untested), the templates and the preset files. OpenRaster (`ora`), new in 0.7.0, and FITS and
Krita (`kra`), new in 0.8.0, are not offered either; they are untested.

## Interface language

**How PhotoCraft picks it**

- Only from its own preferences: the JSON in the frame's `localStorage` under
  `photocraft.preferences`, field `interface.language` (`apps/photocraft-web/src/web.rs:394-405`),
  read once when the app is created, before its first frame (`crates/ui-egui/src/lib.rs:822`,
  `prefs_ui.rs:205-226`).
- The value is `auto` (the default, `crates/engine/src/prefs.rs:263-266`, `:303`) or a language
  code (`de`, `pt-br`, ..., `crates/ui-egui/src/i18n/mod.rs:190-219`) in any letter case; a locale
  tag works too (`de-AT` and `de_DE` give German, `pt-PT` Brazilian Portuguese), anything else
  gives English (`i18n/mod.rs:265-272`, `298-328`). `auto` means the system's language, which the
  web build does not know (`i18n/system.rs:55-58`): English.
- The browser's language does not count: `navigator.languages` only decides which served fonts
  are fetched first (`web.rs:187-197`). There is no URL parameter for the language. So without
  the host's language (in Nextcloud, `photocraft_language` empty, see
  [nextcloud-app.md](../nextcloud-app.md#configuring)), PhotoCraft shows the language the user
  picked in it, else English.

**What the adapter does**

- With the host's language (see [protocol.md](../protocol.md#host-settings)), it writes
  PhotoCraft's code for it into `interface.language` before PhotoCraft's module runs, keeping the
  other preferences (with none stored, it writes only this one; PhotoCraft fills in the rest). It
  notes the code in `craftsuite-layer:photocraft:language` in the same storage (its mark), and
  `ready` reports the tag it applied (`de-AT` gives `de`, `pt-PT` gives `pt-BR`).
- It writes only over a missing language, `auto` or its mark. Any other stored language is one
  the user picked in PhotoCraft: it stays, and `ready` reports `null`.
- Without a host language, or with one not offered here (such as `ja`), a language the adapter
  wrote goes back to `auto` and the mark is removed; anything else stays as it is.
- Unreadable preferences or blocked storage: nothing is written, `ready` reports `null`, and
  PhotoCraft starts as it would without the layer.

**Languages**

- Offered (the keys of the adapter's `LANGUAGES` table): `en`, `cs`, `de`, `el`, `es`, `fr`,
  `id`, `it`, `nl`, `pl`, `pt-BR` (PhotoCraft's `pt-br`), `ru` and `uk`.
- Left out: `ja`, `ko`, `zh-Hans` and `zh-Hant`. The web build draws its interface with its own
  fonts, Inter and JetBrains Mono (`HOSTING.md` of the web build), which have no Chinese, Japanese
  or Korean glyphs, and loads no fallback for them on the web
  (`crates/ui-egui/src/cjk_fonts.rs:3-24`, `:81-91`): their labels show as boxes.
- Not offered yet: Hungarian (`hu`), Turkish (`tr`) and Vietnamese (`vi`), new in 0.8.0
  (`i18n/mod.rs:213-218`). Their menus, options bar and panels were seen complete with 0.8.2, and
  0.7.0 would show English for them; offering them needs the Nextcloud app's list in
  `CraftApps.php` as well as the adapter's table.
- None is known to be partial: each of the 19 catalogs (`crates/ui-egui/src/i18n/*.tsv`) claims
  complete menus, which upstream's tests check for every menu label and every translated literal
  of the interface (`i18n/mod.rs:832-1005`). German, Greek, Russian, Ukrainian and Brazilian
  Portuguese were seen in a frame, French on PhotoCraft's own page; the others were not looked at.
- Save names do not depend on the language: File > New names a document `Untitled-1` in every
  language (since 0.8.0 the New dialog shows the translated name but keeps `Untitled-1` unless
  the user edits it). Only a template opens under the translated `Untitled-N`, which the adapter
  knows (see [How the adapter classifies](#how-the-adapter-classifies)).

**A language the user picks in PhotoCraft**

- Edit > Preferences > Interface… > Language offers Auto and all 20 languages, the left-out ones
  too (`crates/ui-egui/src/prefs_ui.rs:1489-1496`). On Apply or OK the interface switches at once
  (`prefs_ui.rs:919-932`, `lib.rs:1538`), and PhotoCraft stores the choice in the same field,
  merged with what the storage holds (`prefs_ui.rs:466-558`).
- It differs from the adapter's mark, so it wins at every later start, whatever the host's
  language; Auto hands the start back to the host's language. A choice equal to the host's
  language at the time looks like the adapter's own (see [Known gaps](#known-gaps)).
- The choice lives in the frame's storage (see [Hosting notes](#hosting-notes)). With the Craft
  hosting on another site than Nextcloud, browsers partition it, apart from PhotoCraft opened on
  its own site. In the same-site setup [hosting.md](../hosting.md#a-sign-in-in-front-of-the-apps)
  recommends (`craft.example.com` next to `cloud.example.com`) they do not: the host's language,
  and a choice made in either place, apply to both.

## Known gaps

- **Files named like a new document are never saved back.** An opened `Untitled-1.png` or
  `Untitled-1.psd` (also `Untitled.psd`, `Unbenannt-2.psd` and the like) saves as a new file every
  time: `Untitled-1.psd` next to the original, then `Untitled-1 (2).psd`, and so on. A new
  document's save has the same name and nothing in the PSD tells the two apart, so this is the
  price of never replacing the opened file with a new document. Renaming the file in Nextcloud
  before opening it avoids it.
- **Copies made from the opened document replace it when saved.** Image > Duplicate names the
  copy `<name> copy` (`engine/src/image_cmds.rs:682`), Split Channels `<name>_<channel>`
  (`channel_cmds.rs:1456`, `:1459`) and Crop and Straighten Photos `<name> copy <k>`
  (`photo_cmds.rs:859`). Save replaces everything after the last dot with `psd`
  (`ui-egui/src/lib.rs:1229-1234`), so the copy of an opened `photo.psd` saves as `photo.psd`, is a
  Photoshop file and passes as the document: in Nextcloud it replaces the opened file (or the
  `<stem>.psd` created next to an opened PNG), and both tabs then save into it. Nextcloud's file
  versions (where enabled) keep the previous state. A PSD carries nothing that tells the copy from
  the original; a document id that PhotoCraft keeps across saves and gives new documents fresh
  (for example an XMP `xmpMM:DocumentID`) would let the adapter tell them apart, as it does for
  VectorCraft and DesignCraft; the [Upstream](../../README.md#upstream) section lists the
  requests to the Craft projects.
- **A new document the user names like the opened file.** A new document given the opened file's
  stem (typed into the New dialog's name field) saves as `<stem>.psd` and passes as the document.
  Nextcloud's file versions (where enabled) keep the previous state.
- **A smart object's contents stored under the saved name.** Since 0.7.0, Layer > Smart Objects >
  Export Contents downloads a smart object's embedded file under the name stored with it (enabled
  whenever the active layer is a smart object, `engine/src/smart_cmds.rs:1135`). When a PSD
  stored its smart object's file as `photo.psd`, the export of an opened `photo.psd` (or
  `photo.png`) is a Photoshop file under the saved name and passes as the document, as the copies
  above do. PhotoCraft's own smart objects store `<layer name>.pcraft`, which never does.
- **The guard depends on how PhotoCraft reads files.** Should a release read dropped or picked
  files another way (`DataTransfer.items`, the File System Access API), files from elsewhere go
  unnoticed again. The `another type` test fails then.
- **After a file from elsewhere with the same save name**, every later save under the saved name
  is an export, also a save of the opened document, until the frame is reloaded. After a
  `.pcraft` (or any zip, also an OpenRaster `.ora` or a Krita `.kra`) or a template from
  elsewhere, every later save is.
- **Upper-case extensions.** `Photo.PSD` opened as is saves as `Photo.psd`, a document under
  another name, which a host would store next to `Photo.PSD`; two names that differ only in case
  clash on Windows sync clients. The Nextcloud editor page therefore sends the name with a
  lower-case extension (`Photo.psd`), and saves replace `Photo.PSD` in place. Other hosts should
  do the same.
- **`.pdn` saves** are always exports, so each one is a new `.pcraft` file. Recognising
  PhotoCraft's own format as a save needs a check of its bytes and a real `.pdn` to test with.
- **`.pcraft` documents** come back under their stored name. When that differs from the file's
  stem, every save is an export.
- **No unsaved-changes signal** in the protocol (PhotoCraft's `beforeunload` handler could be
  one). The host must warn on close.
- **`delivered` is not "opened".** The host cannot tell whether PhotoCraft could read the file or
  is waiting in a prompt.
- **Saved means downloaded.** PhotoCraft marks the document saved when the download starts. If
  the host cannot store the file, the translator's fallback browser download is the copy the user
  keeps.
- **A user's language equal to the host's.** PhotoCraft stores no sign of who picked a language,
  so a user who picks the language the host sets at the time is taken for the host's default: a
  later change of the host's language moves that user along (see
  [Interface language](#interface-language)).

## Hosting notes

- PhotoCraft's `HOSTING.md` (in the web build) allows cross-origin iframes and asks for no
  isolation headers (no COOP/COEP). It asks not to send `X-Frame-Options: DENY` or a
  `frame-ancestors` that excludes the embedding page. For a sandboxed iframe it needs at least
  `allow-scripts allow-same-origin allow-downloads allow-popups`.
- The app reads `cpu` and `webgl` anywhere in its query string as renderer flags
  (`web.rs:55-63`): the app URL must not contain those letters in its query by accident.
- The `.wasm` file of 0.8.2 has 24,164,396 bytes (about 11.1 MB with gzip, 9.6 MB with Brotli at
  quality 6). Serve it compressed and with a long cache time, as `HOSTING.md` says. Since 0.17.0
  the app comes as already compressed parts in `app/` (14.8 MB in 0.22.0), loaded after the
  start; for users below about 2 Mbit/s, pass `--startup-timeout 180000`
  ([hosting.md](../hosting.md#startup-timeout)).
- Since 0.17.0 the hosting must copy the snippet the app imports into `app/snippets/` (see
  [What the web build does](#what-the-web-build-does)); `inject-translator.sh` does it.
- A `.wasm` file that is missing or cannot be compiled makes the loader fail, and the host gets
  `the app failed to load: ...` (see [protocol.md](../protocol.md#errors)).
- Preferences live in the frame's `localStorage` (`photocraft.preferences`), brush presets in its
  IndexedDB. Browsers that partition or block third-party storage may forget them between visits.
  The host's language goes into the preferences too, so with blocked storage PhotoCraft starts in
  English (see [Interface language](#interface-language)).
- Keyboard shortcuts reach the app after the user clicks into the frame.

## Tests

`photocraft.spec.ts` runs the translator inside the real web build, in the Playwright projects
`photocraft-chromium` and `photocraft-webkit`. Like the other `<app>-webkit` projects,
`photocraft-webkit` does not decide CI or canary runs until it has passed on a GitHub runner
(see [development.md](../development.md#continuous-integration)). The core's fallbacks and the
inactive cases are tested with PdfCraft and the stub app, not here.

The spec has five tests, and its header lists them with their scenarios. The first three are the
contract tests; the canary runs them apart from the `language` test (tagged `@language`) and the
`@ui` test.

| Test | What it checks |
|---|---|
| `contract` | An allowed host, `probe.psd` opened: the handshake with the served app version, then the open. An edit (Invert) saved with Ctrl+S arrives as the document `probe.psd`, a PSD with the edit; a second edit (Desaturate) saved with Save As is the document again. Quick Export as PNG arrives as an export `probe.png`. Nothing becomes a browser download, also not after the deadlines for the host's confirmation and result. |
| `another type` | `probe.png` opened: Ctrl+S arrives as the document `probe.psd` with the open's `openId`, and so does the second Ctrl+S (since 0.25.0 a first Ctrl+S before a layer is added arrives as an export `probe.png`, and a new layer, Ctrl+Shift+N and Enter, is the change before each save that needs `<stem>.psd` or a changed document); Quick Export as PNG, under the opened file's own name, is an export. A different `probe.psd` opened with File > Open, and in Chromium one dropped from the desktop on the menu bar (where it opens as a tab; on the canvas 0.10.0 places it as a layer), saves as an export. `Untitled-1.png` opened (the PNG fixture under that name): its own save and that of a new document (File > New, Enter), both `Untitled-1.psd`, arrive as exports. The blank of the "+ New" entry in Files (`craftsuite_layer/assets/blank.psd`) opens, and its first Ctrl+S (since 0.25.0 after a new layer) arrives as the document `blank.psd` (no `follows`) and not as a browser download. |
| `startup` | An IndexedDB that never answers, and since 0.17.0 a download of the app (`app/*.part-*`) held back for 16 s: PhotoCraft takes drops only after 10 s (26 s), and the host gets no error, then `ready` and `delivered`. |
| `language` | The host's `de` (`lang=de`): `ready` reports `de`, the stored `interface.language` and the adapter's mark are `de`, and the palette runs `Öffnen` (File > Open in German), which opens the file picker. Then, with no PhotoCraft running, `fr` is stored as the user's own choice, and PhotoCraft starts again with the host's `de`: `ready` reports `null`, `fr` stays, and the palette runs `Ouvrir` (File > Open in French). |
| `ui` (`@ui`) | The paths that need pointer clicks: File > Save in the menu bar saves the document; the Export button of the Export As dialog exports `probe.png`; the first name on About > Contributors (a link, with target `_blank` since 0.7.0; since 0.24.0 the GitHub link on the About tab) opens a new window and the editor stays. |

A test with several scenarios (`another type`, `ui`) runs each in a page of its own and reports
every scenario that fails as `scenario failed: <title>`, not only the first. The drop from the
desktop needs the DevTools protocol, so WebKit notes it as a skipped scenario.

The fixtures are written by
[`tests/e2e/fixtures/photocraft/make-fixtures.mjs`](../../tests/e2e/fixtures/photocraft/make-fixtures.mjs):
a 64x48 PSD and the same picture as a PNG, and a different 40x40 PSD under the same name.

The tests drive PhotoCraft with the keyboard and the command palette (Ctrl+F; since 0.25.0 Ctrl+F
opens the Search panel instead, whose field the tests click before they type a label, then
Down and Enter run the first hit), with the
shortcuts and English command labels from PhotoCraft's `crates/ui-egui/src/menu_catalog.rs`. They
check the saved picture in the PSD's merged image. Only the `ui` test also clicks with the
pointer; its click positions are in the `AT` table of the spec, measured on 0.7.0 (still right
for 0.8.2, whose File menu rows are unchanged) at a 1400x900 viewport with the locale `en-US`.
The position of File > Save follows from `FILE_MENU`: the File menu's rows down to Save as
`menu_catalog.rs` and `menus.rs` build them (24 px per row, 9 px per separator), and the top of
its first row, which is 22 px lower once the menu is taller than the frame and gets scroll arrows
(the File menu since 0.7.0). Two things differ in WebKit:

- Playwright's Desktop Safari has a macOS user agent, and egui takes the platform from it. So
  PhotoCraft orders dialog buttons the macOS way (Cancel, then Export;
  `crates/ui-egui/src/widgets.rs:1070-1077`), and `AT` has both positions.
- The spec sets the device scale factor to 1. At Desktop Safari's 2, software rendering made
  PhotoCraft's frames 6 to 10 times slower, and a click on a contributor's link mostly selected
  its text instead of following it: egui takes a press it sees for longer than 0.8 s for a drag
  (`input_state/mod.rs` in egui 0.36). Even at 1, that happened in 1 of 12 WebKit runs on a busy
  machine, so a click on the link that opens nothing and leaves the editor in the frame is tried
  once more, with a warning and a screenshot in the report.

The `language` test types the German and French labels of File > Open instead
(`crates/ui-egui/src/i18n/de.tsv`, `fr.tsv`): the palette puts the command whose shown label is
exactly what was typed first (`palette.rs`), so `Öffnen` runs File > Open only in German and
`Ouvrir` only in French. Its second start stores the user's `fr` before PhotoCraft runs, as a
choice from an earlier visit would be. The other tests start without a language, so in English,
which the `AT` positions need.

When a new release fails the canary:

- **Contract tests fail.** The release changed something the translator relies on (see
  [architecture.md](../architecture.md#upstream-coupling-points)): for PhotoCraft also the save
  name, the drop target's delay, the way it reads user files or where it keeps its interface
  language. Sites that host the app should hold the release back until the adapter or the core is
  fixed.
- **Only the `@ui` test fails.** A menu, dialog or button moved. For File > Save, compare the File
  rows of `menu_catalog.rs` with `FILE_MENU` (0.7.0 added Open EXR Parts above Save, a release
  after 0.16.0 Open as Smart Object) and check whether the menu still scrolls; re-measure the
  other positions in `AT` for the paths it reports. The translator is not at fault.
- **A command label or shortcut changed upstream.** The palette then runs another command or
  none, and the tests that use it fail: `Quick Export as PNG File` and the shortcuts for Invert,
  Desaturate, Save As, File > Open and File > New in the contract tests, the German and French
  labels of File > Open in the `language` test, `About PhotoCraft` and Export As
  (Ctrl+Alt+Shift+W) in the `@ui` test. Check them against `menu_catalog.rs` (and the catalogs in
  `crates/ui-egui/src/i18n/`) and update the spec before holding a release back.

## Upstream

An embedding API for the web build is requested in
[storytold/photocraft#1614](https://github.com/storytold/photocraft/issues/1614), and
[pull request #2263](https://github.com/storytold/photocraft/pull/2263) proposes
`window.photocraft` and a `postMessage` API enabled with `?embed=<origin>` (open, not merged as of
2026-10-10; 0.8.2 does not have it). The host must not enable it while it relies on the
translator; see [architecture.md](../architecture.md#native-embedding-apis).
