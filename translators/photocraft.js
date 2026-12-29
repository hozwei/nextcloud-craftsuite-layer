/*
 * craftsuite-layer adapter for PhotoCraft
 * SPDX-FileCopyrightText: 2026 The nextcloud-craftsuite-layer contributors
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Load right after core.js. What PhotoCraft (web build, checked with 0.8.2) does and why the rules
 * below follow from it is described in docs/apps/photocraft.md:
 *  - It takes dropped files on its canvas (canvas#photocraft_canvas, through eframe); the core's
 *    default drop target fits. On the web up to 0.9.0 every drop opens a new document tab, also
 *    while a document is open; since 0.10.0 a drop on the active document's canvas places the
 *    files into it as layers. The host's file arrives while no document is open, so it opens.
 *  - Every download (Save, Save As, Export As, Quick Export as PNG, Save for Web, a smart object's
 *    Export Contents, swatch, preset, contour and measurement exports) is a Blob behind a hidden
 *    <a download> that is clicked and removed; the object URL is revoked after 10 s. The Blob type
 *    follows the extension.
 *  - Save and Save As show no dialog on the web. A dropped file has no path, so Save writes
 *    '<stem>.psd' (a .pdn: '<stem>.pcraft'), a full rewrite. Only a PSD opened under a lowercase
 *    '.psd' name comes back under its own name. The document then takes the name it was saved
 *    under, and every later Save writes that name again.
 *  - Since 0.25.0 Save writes nothing while the document is unchanged, and a document with only
 *    its background in the format it was opened from, under its own name ('photo.png'), like
 *    Quick Export as PNG: such a save is an export by the rule below. With layers it writes
 *    '<stem>.psd' as before.
 *  - Flat exports keep the stem: Quick Export as PNG of an opened 'photo.png' downloads 'photo.png',
 *    a flattened copy. Such a download is never the document.
 *  - Files can also reach the app from the user (a drop from the desktop, File > Open). PhotoCraft
 *    saves most of them as '<stem>.psd' as well, so one with the opened file's stem would come back
 *    under the opened name with other content. A .pcraft saves under the document name stored in
 *    it, and a template (.psdt) opens as 'Untitled-N', so their save names cannot be told from
 *    their file names.
 *  - New documents are named 'Untitled-1' (File > New), 'Untitled' (File > New from Clipboard),
 *    'Untitled-N' (templates) or the like, also translated ('Unbenannt-1'), and save as
 *    '<name>.psd' without a dialog. A PSD carries nothing that tells two documents apart.
 *  - Some commands make new documents from the open one whose names keep its file name: Image >
 *    Duplicate ('photo.psd copy'), Split Channels ('photo.psd_Red') and Crop and Straighten Photos
 *    ('photo.psd copy 2'). Save cuts the name at its last dot, so they save as 'photo.psd' too and
 *    pass as the document: a known gap (docs/apps/photocraft.md), which only a document id in
 *    PhotoCraft's files could close. So does a smart object's Export Contents (since 0.7.0) when
 *    the PSD stored its file under the saved name.
 *
 * Rule: a download is the document only if it has exactly the name PhotoCraft saves the opened
 * file under (savedName: '<stem>.psd', so 'photo.png' gives 'photo.psd' and the host keeps the
 * PNG and stores 'photo.psd' next to it), that name ends in '.psd' or '.psb', its stem is not a
 * name PhotoCraft gives new documents, its bytes are a Photoshop file ('8BPS', version 1 or 2),
 * no file with the same save name reached the app from elsewhere in this frame, and no .pcraft
 * or template did. Everything else becomes a new file.
 */
(() => {
  'use strict';
  if (!window.craftsuiteLayer) return; // core inactive (not framed, not configured, no https)

  // '8BPS' and the version as a big-endian u16: 1 is PSD, 2 is PSB. PhotoCraft writes a PSB under a
  // '.psd' name when the image is wider or taller than 30000 px or larger than 2 GB.
  const isPhotoshopFile = (b) => b.length >= 26 && b[0] === 0x38 && b[1] === 0x42 && b[2] === 0x50 &&
    b[3] === 0x53 && b[4] === 0 && (b[5] === 1 || b[5] === 2);

  // The name without its last extension, as PhotoCraft replaces it when it picks the save name.
  const stem = (name) => {
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(0, dot) : name;
  };

  // The core's safeName (core.js), which every save name passes through before it reaches
  // classify(): the stem of a foreign file is compared after the same changes.
  const MAX_NAME = 200;
  const safeName = (raw) => {
    let name = String(raw || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '_');
    if (name.length > MAX_NAME) {
      const dot = name.lastIndexOf('.');
      const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
      name = name.slice(0, MAX_NAME - ext.length).replace(/[\uD800-\uDBFF]$/, '') + ext;
    }
    name = name.replace(/^[\s.]+/, '').replace(/[\s.]+$/, '');
    return name || 'download';
  };

  // Names PhotoCraft gives new documents: 'Untitled-1' from File > New (new_doc_ui.rs), 'Untitled'
  // from New from Clipboard and file.new without a name, the first free 'Untitled-N' for a
  // template (file_open.rs, with the translated base), 'Untitled_Panorama<n>' and 'Untitled_HDR<n>'
  // (photo_cmds.rs). The translations of 'Untitled' are those of the 0.8.2 catalogs
  // (crates/ui-egui/src/i18n/*.tsv; 0.8.0 added Hungarian, Turkish and Vietnamese).
  const UNTITLED = new RegExp('^(?:(?:' + ['Untitled', 'Unbenannt', 'Sans titre', 'Sin título', 'Senza titolo',
    'Sem título', 'Naamloos', 'Bez názvu', 'Bez tytułu', 'Без имени', 'Без назви', 'Χωρίς τίτλο',
    'Tanpa Judul', '名称未設定', '未标题', '未命名', '제목 없음', 'Névtelen', 'İsimsiz',
    'Chưa đặt tên'].join('|') + ')(?:-\\d+)?|Untitled_(?:Panorama|HDR)\\d+)$', 'u');

  // The settings core.js was given on its tag: the app version (data-app-version; none counts as
  // the newest) and the startup timeout (data-startup-timeout, else the core's 60 s).
  const coreTag = document.querySelector('script[data-allowed-origins]');
  const appVersion = coreTag && coreTag.dataset.appVersion ? coreTag.dataset.appVersion : null;
  const startupTimeout = (() => {
    const n = Number(coreTag && coreTag.dataset.startupTimeout);
    return Number.isFinite(n) && n > 0 ? n : 60000; // as core.js reads it
  })();
  // major.minor.patch, anything after '-' or '+' ignored; an unknown version counts as the newest.
  const atLeast = (version, wanted) => {
    if (!version) return true;
    const parts = (v) => String(v).split(/[-+]/)[0].split('.').map((x) => (/^\d+$/.test(x) ? Number(x) : 0));
    const a = parts(version);
    const b = parts(wanted);
    for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
    return true;
  };
  // Since 0.17.0 the page's loader starts a small boot module, which dispatches
  // TrunkApplicationStarted and only then downloads the app itself (app/, about 15 MB): its drop
  // target comes when that download is done, 15 s after the start on an 8 Mbit/s line. Up to
  // 0.16.0 the loader started the whole app, and only the preset storage came in between.
  const BOOT_MODULE = atLeast(appVersion, '0.17.0');

  // Preset files open no document (preset_files_ui.rs, PRESET_EXTS, and the Preset Manager's own
  // .pcpresets): a brush named like the image must not block its saves.
  const PRESET = /\.(abr|grd|aco|ase|kys|psp|pcpresets)$/i;
  // A zip is a .pcraft by content (format/src/lib.rs is_pcraft), since 0.7.0 an OpenRaster file
  // (.ora) or since 0.8.0 a Krita file (.kra), both of which save as '<stem>.psd'. All count as a
  // .pcraft: telling them apart would only turn fewer saves into new files.
  const ZIP = [0x50, 0x4b, 0x03, 0x04];

  // Files the app read from a user's own drop or from its file picker. The core's drop is
  // synthetic (isTrusted false) and does not count. PhotoCraft 0.8.2 reads both through `files`
  // (eframe's drop handler and the file picker's <input type=file>); should a release read them
  // another way, such files go unnoticed again (see docs/apps/photocraft.md, known gaps).
  // foreignStems: the stems of the names PhotoCraft saves them under ('<stem>.psd', after the
  // core's safeName). foreignUnnamed: a .pcraft or a template came in, whose save name is not
  // its file's: from then on no save is the document.
  const foreignStems = new Set();
  let foreignUnnamed = false;
  const seen = new WeakSet();
  const noteForeign = (file) => {
    if (!(file instanceof File) || seen.has(file)) return;
    seen.add(file);
    const name = String(file.name);
    if (PRESET.test(name)) return;
    if (/\.(pcraft|psdt)$/i.test(name)) {
      foreignUnnamed = true;
      return;
    }
    foreignStems.add(stem(safeName(stem(name) + '.psd')));
    file.slice(0, 4).arrayBuffer().then((head) => {
      const b = new Uint8Array(head);
      if (ZIP.every((x, i) => b[i] === x)) foreignUnnamed = true;
    }, () => { foreignUnnamed = true; });
  };
  const watchFiles = (proto, counts) => {
    const desc = Object.getOwnPropertyDescriptor(proto, 'files');
    if (!desc || typeof desc.get !== 'function' || !desc.configurable) return;
    Object.defineProperty(proto, 'files', {
      ...desc,
      get() {
        const list = desc.get.call(this);
        try {
          if (list && counts(this)) for (const file of list) noteForeign(file);
        } catch { /* never break the app's read */ }
        return list;
      },
    });
  };
  watchFiles(DataTransfer.prototype, () => {
    const event = window.event; // the drop being dispatched, if any
    return !!event && event.type === 'drop' && event.isTrusted;
  });
  watchFiles(HTMLInputElement.prototype, (input) => input.type === 'file');

  // The interface language comes only from PhotoCraft's preferences, the JSON in localStorage
  // 'photocraft.preferences', field interface.language: 'auto' (English on the web: the web build
  // has no system language, crates/ui-egui/src/i18n/system.rs:55-58) or one of its codes
  // (apps/photocraft-web/src/web.rs:394-405). It reads them once when the app is created; Edit >
  // Preferences > Interface stores the user's choice there. BCP 47 tag -> PhotoCraft's code; left
  // out: ja, ko, zh-Hans and zh-Hant, which the web build draws without a font, and hu, tr and vi
  // (new in 0.8.0), which the Nextcloud app does not offer yet.
  const LANGUAGES = { en: 'en', cs: 'cs', de: 'de', el: 'el', es: 'es', fr: 'fr', id: 'id', it: 'it', nl: 'nl', pl: 'pl', 'pt-BR': 'pt-br', ru: 'ru', uk: 'uk' };
  const PREFS = 'photocraft.preferences';
  // The code this adapter wrote last; a stored language that differs (and is not 'auto') is the
  // user's own choice in the app, which the host's language does not replace.
  const MARK = 'craftsuite-layer:photocraft:language';

  window.craftsuiteLayer.register({
    app: 'photocraft',
    // The host's language, written into PhotoCraft's preferences before its module reads them.
    // With no host language, a value this adapter wrote goes back to 'auto'. Blocked or unreadable
    // storage is left alone: PhotoCraft then starts as it would without the layer.
    language(tag, util) {
      try {
        const key = util.matchLanguage(tag, LANGUAGES);
        const raw = localStorage.getItem(PREFS);
        const prefs = raw === null ? {} : JSON.parse(raw);
        if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return null;
        if (prefs.interface === undefined) prefs.interface = {};
        const ui = prefs.interface;
        if (!ui || typeof ui !== 'object' || Array.isArray(ui)) return null;
        const stored = typeof ui.language === 'string' ? ui.language.toLowerCase() : 'auto';
        const mark = localStorage.getItem(MARK);
        if (stored !== 'auto' && stored !== mark) return null;
        const code = key ? LANGUAGES[key] : mark !== null ? 'auto' : null;
        if (code === null) return null;
        ui.language = code;
        localStorage.setItem(PREFS, JSON.stringify(prefs));
        if (key) localStorage.setItem(MARK, code);
        else localStorage.removeItem(MARK);
        return key;
      } catch {
        return null;
      }
    },
    // PhotoCraft waits up to 10 s for its preset storage (IndexedDB) before it takes drops; since
    // 0.17.0 the app's download comes before that, so it may take as long as the whole start.
    dropTargetTimeout: BOOT_MODULE ? Math.max(15000, startupTimeout) : 15000,
    // Save As on the web: the opened name with the extension replaced, lower case (file_dialog.rs).
    savedName(name) {
      return stem(name) + (/\.pdn$/i.test(name) ? '.pcraft' : '.psd');
    },
    // 'document' may replace the opened file; everything else becomes a new file. A file whose
    // stem is a new document's name ('Untitled-1.png') is never saved back: a new document saves
    // under the same name, and nothing in the bytes tells the two apart.
    // Known gap: a new document (File > New) given the opened file's stem as its name.
    classify(save, entry) {
      if (save.name !== entry.savedName || !/\.ps[db]$/.test(save.name)) return 'export';
      if (UNTITLED.test(stem(save.name))) return 'export';
      if (foreignUnnamed || foreignStems.has(stem(save.name))) return 'export';
      return isPhotoshopFile(save.bytes) ? 'document' : 'export';
    },
  });
})();
