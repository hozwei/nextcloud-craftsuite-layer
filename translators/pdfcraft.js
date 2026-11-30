/*
 * craftsuite-layer adapter for PdfCraft
 * SPDX-FileCopyrightText: 2026 The nextcloud-craftsuite-layer contributors
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Load right after core.js. What PdfCraft (web build, checked with 0.7.1) does and why the rules
 * below follow from it is described in docs/apps/pdfcraft.md:
 *  - It takes dropped files on its canvas; the core's default drop target fits.
 *  - Every download (Save, Print to PDF, exports, Action Wizard, split parts) is a Blob behind a
 *    detached <a download>. Its type is always application/pdf, so it says nothing. (Since 0.6.0,
 *    with '?host=parent' in its URL, it posts saves to a parent on its own origin instead; the
 *    hosting must not set it.)
 *  - Save names the file exactly like the opened document. It writes an incremental update (the
 *    saved bytes start with the bytes last saved), except after redaction, Sanitize document,
 *    Remove hidden information or a security change, or for a file it repaired on open: then it
 *    rewrites the whole file, and every later Save appends to the bytes it wrote. The Action
 *    Wizard also uses the document's name but rewrites the file, so the name alone does not
 *    identify a save.
 *  - Its interface language comes only from its own preferences: 'auto' (English on the web) or
 *    one of its codes in any letter case. Up to 0.22 they are the JSON in localStorage 'pdfcraft'
 *    (formerly 'printcraft'), field 'language' (apps/pdfcraft-web/src/main.rs:27-29,
 *    crates/ui-egui/src/lib.rs 1869-1871). Since 0.23.0 they are the settings store of craft-libs
 *    (crates/settings, LocalStorageFiles): the TOML text in localStorage 'pdfcraft/config.toml',
 *    key 'language' of the table [behavior] (crates/ui-egui/src/app/settings.rs); the old JSON is
 *    not read on the web. It reads them once when the app is created, and Edit > Preferences
 *    stores the user's choice there.
 *  - Since 0.23.0 it saves a document without a file of its own, Save As and Save a Copy through
 *    showSaveFilePicker where the page has it (Chromium), else through a download (craft-libs
 *    crates/platform/src/browser_files.rs, BrowserFiles::save). In a frame of another origin
 *    Chromium refuses the picker and PdfCraft falls back to the download, which the core turns
 *    into a save. Exports to Word, Excel, PowerPoint and HTML ask for a save picker the web build
 *    never shows, so they fail in 0.23.0 with or without the layer (docs/apps/pdfcraft.md).
 */
(() => {
  'use strict';
  if (!window.craftsuiteLayer) return; // core inactive (not framed, not configured, no https)

  // The app version core.js was given (data-app-version), or null when the host did not say.
  const appVersion = (() => {
    const script = document.querySelector('script[data-app-version]');
    return script && script.dataset.appVersion ? script.dataset.appVersion : null;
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
  // Where the preferences are (see the header): the TOML settings store since 0.23.0.
  const TOML_SETTINGS = atLeast(appVersion, '0.23.0');
  const CONFIG = 'pdfcraft/config.toml';

  // The languages the web build shows, BCP 47 tag -> PdfCraft's code. Left out: zh-Hans, zh-Hant
  // and te, which it draws with missing glyphs, and ja and ar, which the 0.7.1 web build draws as
  // boxes (its release lacks their fonts; 0.6.0 drew them).
  const LANGUAGES = { en: 'en', bg: 'bg', cs: 'cs', de: 'de', es: 'es', fr: 'fr', hu: 'hu', it: 'it', pl: 'pl', 'pt-BR': 'pt-br', ru: 'ru', uk: 'uk' };
  const PREFS = 'pdfcraft';
  // The codes this adapter has written (a JSON list). A stored language that is none of them (and
  // not 'auto') is the user's own choice in the app, which the host's language does not replace.
  // A list, not the last code: a PdfCraft that is still open writes its preferences back from
  // memory (every 30 s and when it loses the focus), so a language from an earlier start can come
  // back after a later start wrote another.
  const MARK = 'craftsuite-layer:pdfcraft:language';
  const written = () => {
    try {
      const list = JSON.parse(localStorage.getItem(MARK) ?? '[]');
      return Array.isArray(list) ? list.filter((code) => typeof code === 'string') : [];
    } catch {
      return [];
    }
  };

  // The language in config.toml, read and written line by line. The store writes standard tables
  // with one `key = "value"` per line (toml_edit), and so does this adapter. Any other form of
  // [behavior] or of its language (an inline or dotted table, a value that is not a plain string)
  // gives null: the adapter then leaves the file alone. Comments and other keys stay as they are.
  const TABLE = /^\s*\[\s*([A-Za-z0-9_-]+)\s*\]\s*(#.*)?$/;
  const LANGUAGE_LINE = /^(\s*language\s*=\s*)"([A-Za-z0-9_-]*)"(\s*(#.*)?)$/;
  const readConfig = (text) => {
    const lines = text.split('\n');
    let table = ''; // '' before the first table header
    let header = -1;
    let line = -1;
    let value = null;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].replace(/\r$/, '');
      if (/^\s*\[/.test(l)) {
        const m = TABLE.exec(l);
        table = m ? m[1] : '?'; // '?': an array of tables, a dotted or quoted name
        if (table === 'behavior') {
          if (header >= 0) return null;
          header = i;
        }
      } else if (table === '' && /^\s*"?behavior"?\s*[.=]/.test(l)) {
        return null;
      } else if (table === 'behavior' && /^\s*"?language"?\s*[.=]/.test(l)) {
        const m = LANGUAGE_LINE.exec(l);
        if (!m || line >= 0) return null;
        line = i;
        value = m[2];
      }
    }
    return { lines, header, line, value };
  };
  const withLanguage = (config, code) => {
    const lines = [...config.lines];
    const entry = `language = "${code}"`;
    if (config.line >= 0) {
      const l = lines[config.line];
      const cr = l.endsWith('\r') ? '\r' : '';
      lines[config.line] = l.replace(/\r$/, '').replace(LANGUAGE_LINE, (_, key, _old, rest) => `${key}"${code}"${rest}`) + cr;
    } else if (config.header >= 0) {
      lines.splice(config.header + 1, 0, entry);
    } else {
      while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
      if (lines.length > 0) lines.push('');
      lines.push('[behavior]', entry, '');
    }
    return lines.join('\n');
  };

  window.craftsuiteLayer.register({
    app: 'pdfcraft',
    // The host's language, written into PdfCraft's preferences before its module reads them. With
    // no host language, a value this adapter wrote goes back to 'auto'. Blocked or unreadable
    // storage is left alone: PdfCraft then starts as it would without the layer.
    language(tag, util) {
      try {
        const key = util.matchLanguage(tag, LANGUAGES);
        let stored;
        let store;
        if (TOML_SETTINGS) {
          const config = readConfig(localStorage.getItem(CONFIG) ?? '');
          if (!config) return null;
          stored = config.value === null ? 'auto' : config.value.toLowerCase();
          store = (code) => localStorage.setItem(CONFIG, withLanguage(config, code));
        } else {
          const raw = localStorage.getItem(PREFS) ?? localStorage.getItem('printcraft');
          const prefs = raw === null ? {} : JSON.parse(raw);
          if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return null;
          stored = typeof prefs.language === 'string' ? prefs.language.toLowerCase() : 'auto';
          store = (code) => {
            prefs.language = code;
            localStorage.setItem(PREFS, JSON.stringify(prefs));
          };
        }
        const marks = written();
        if (stored !== 'auto' && !marks.includes(stored)) return null;
        const code = key ? LANGUAGES[key] : marks.length > 0 ? 'auto' : null;
        if (code === null) return null;
        store(code);
        if (key) localStorage.setItem(MARK, JSON.stringify([...new Set([...marks, code])]));
        else localStorage.removeItem(MARK);
        return key;
      } catch {
        return null;
      }
    },
    // A rewritten Save arrives as an export (a new file; the opened file keeps what was removed).
    // PdfCraft goes on editing the bytes it wrote, so the core sends a later save that extends
    // such a stored export as the document, with `follows` naming that export: the host keeps
    // saving into the new file instead of making another one per save.
    continuesExports: true,
    // 'document' may replace the opened file; everything else becomes a new file.
    // Known gap: the Action Wizard on a signed PDF also writes incrementally and passes as 'document'.
    async classify(save, entry, util) {
      if (save.name !== entry.name) return 'export';
      return (await util.extendsOpened(save.bytes, entry)) ? 'document' : 'export';
    },
  });
})();
