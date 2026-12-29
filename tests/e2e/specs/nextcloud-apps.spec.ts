// SPDX-FileCopyrightText: 2026 The nextcloud-craftsuite-layer contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Nextcloud app's editor page with the real builds of PhotoCraft, VectorCraft and DesignCraft,
// which save the opened file under another name or type: the first save of the document creates
// a new file next to the original and the name label shows it, later saves replace that file
// (and Nextcloud keeps a version), the original stays as it was, and nothing is downloaded; and
// with WordCraft, whose saves of a Word file another program wrote are copies (docs/protocol.md,
// "Copies"): the first becomes a new file, later ones replace it. Checked through WebDAV. One
// test per app:
//
//   photocraft    an opened probe.png, next to an unrelated 'Probe.PSD': Ctrl+S after an edit
//                 and a new layer creates 'probe (2).psd' ('probe.psd' would clash with
//                 'Probe.PSD' on Windows and macOS sync clients), a second save replaces it;
//                 Quick Export as PNG becomes a new file
//   vectorcraft   an opened probe.svg: Ctrl+S and Enter in the Save As dialog create
//                 probe.vectorcraft next to it, a second Ctrl+S replaces it
//   designcraft   an opened from-indesign.idml: Ctrl+S creates from-indesign.designcraft next to
//                 it, a save after an edit replaces it; Export Page as PNG (Ctrl+E) becomes a new
//                 file
//   wordcraft     an opened from-word.docx (written by Word): Ctrl+S after an edit saves it under
//                 the same name, which becomes 'from-word (2).docx' next to it (the name label
//                 still shows the original); a second Ctrl+S after another edit replaces that
//                 file, and the name label shows it; the original stays byte for byte as it was
//
// The steps that drive each app use the keyboard, as in <app>.spec.ts (which has the sources of
// the shortcuts and command labels). Needs a Nextcloud with the app enabled and photocraft_url,
// vectorcraft_url, designcraft_url and wordcraft_url set to the test server's /<app>/, and
// NEXTCLOUD_URL, NEXTCLOUD_USER, NEXTCLOUD_PASSWORD (docs/development.md). Each test works in a
// folder of its own.

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { test, expect, type Frame, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { appFrames, focusCanvas, PALETTE_KEYS, press, settle, waitForTextEditing } from '../lib/craft-ui.ts';
import { appView, login, nameLabel, newFolder, openEditor, status, trackDownloads, type Folder } from '../lib/nextcloud.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url));

test.setTimeout(240_000);
// The apps' command labels depend on the language.
test.use({ locale: 'en-US' });

// A save takes a moment in software rendering; the page reports it once Nextcloud has the file.
const SAVE_TIMEOUT = 60_000;

// The first save of the document under the name the app gives it: a new file next to the
// original, which the name label shows from then on. Returns its file id.
async function expectCreated(page: Page, folder: Folder, name: string, files: string[]): Promise<number> {
  await expect(status(page)).toHaveText(`Saved as ${name} next to the original. Later saves go there.`, { timeout: SAVE_TIMEOUT });
  await expect(nameLabel(page), 'the name label shows the file saves go to').toHaveText(name);
  expect(await folder.names(), 'files in the folder').toEqual([...files, name].sort());
  await folder.untilNextSecond(name); // so that the next save keeps this one as a version
  return folder.fileId(name);
}

// A later save of the document: it replaces that file in place (the same file id), Nextcloud
// keeps the version before, and no further file appears.
async function expectReplaced(page: Page, folder: Folder, name: string, id: number, before: Buffer, files: string[]): Promise<Buffer> {
  await expect(status(page)).toHaveText(`Saved ${name}`, { timeout: SAVE_TIMEOUT });
  const saved = await folder.get(name);
  expect(saved.equals(before), `${name} holds the new save`).toBe(false);
  expect(await folder.fileId(name), `${name} replaced in place, not deleted and created again`).toBe(id);
  expect(await folder.versions(id), `older versions of ${name}`).toBeGreaterThanOrEqual(1);
  expect(await folder.names(), 'files in the folder').toEqual([...files].sort());
  return saved;
}

// The originals the test put there, byte for byte.
async function expectUnchanged(folder: Folder, files: Record<string, Buffer>) {
  for (const [name, data] of Object.entries(files)) expect((await folder.get(name)).equals(data), `${name} unchanged`).toBe(true);
}

// An export: a new file, under the first free name, which the name label does not follow.
async function expectExported(page: Page, folder: Folder, before: string[], document: string): Promise<string> {
  await expect(status(page)).toHaveText(/^Saved as a new file: /, { timeout: SAVE_TIMEOUT });
  const added = (await folder.names()).filter((n) => !before.includes(n));
  expect(added, 'one new file').toHaveLength(1);
  await expect(status(page)).toHaveText(`Saved as a new file: ${added[0]}`);
  await expect(nameLabel(page), 'the name label still shows the document').toHaveText(document);
  return added[0];
}

const PNG_SIGNATURE = '\x89PNG\r\n\x1a\n';

test('photocraft: an opened PNG is saved as a PSD next to it, under a name free in any letter case', async ({ page, request }) => {
  const PNG = fixture('photocraft/probe.png');
  const OTHER = fixture('photocraft/probe.psd'); // another picture, as if from elsewhere
  const originals = { 'probe.png': PNG, 'Probe.PSD': OTHER };
  const folder = await newFolder(request, originals);
  await login(page);
  const downloads = trackDownloads(page);
  const app = await openEditor(page, await folder.fileId('probe.png'), 'photocraft');
  const SAVED = 'probe (2).psd';

  // PhotoCraft's shortcuts (photocraft.spec.ts): Ctrl+I inverts, Ctrl+Shift+N and Enter add a
  // layer. Since 0.25.0 Save writes a document with only its background as a PNG under its own
  // name (a new file, like Quick Export) and nothing while it is unchanged: a new layer before
  // each save makes it a changed PSD, as in photocraft.spec.ts (addLayer).
  const addLayerAndSave = async () => {
    await test.step('ui: Control+Shift+n, Enter (a new layer), then Control+s', async () => {
      await press(page, app, 'Control+Shift+n');
      await settle(appView(page), app); // the New Layer dialog
      await page.keyboard.press('Enter');
      await settle(appView(page), app);
      await press(page, app, 'Control+s');
    });
  };
  // A command from the Search panel (Ctrl+F) of PhotoCraft 0.25.0, the tested version: its field
  // takes no focus of its own, so a click (photocraft.spec.ts, AT.searchField), the label, then
  // Down to the first hit and Enter.
  const search = async (label: string) => {
    await test.step(`ui: run "${label}" from the Search panel`, async () => {
      await press(page, app, PALETTE_KEYS.photocraft);
      await settle(appView(page), app);
      const box = (await appView(page).boundingBox())!;
      await page.mouse.move(box.x + box.width - 157, box.y + 135);
      await appFrames(app, 2);
      await page.mouse.click(box.x + box.width - 157, box.y + 135);
      await waitForTextEditing(app, true, 'the field of the Search panel took no focus');
      await page.keyboard.insertText(label);
      await appFrames(app, 3);
      await page.keyboard.press('ArrowDown');
      await appFrames(app, 2);
      await page.keyboard.press('Enter');
    });
  };

  let first: Buffer = Buffer.alloc(0);
  let id = 0;

  await test.step('Ctrl+S after an edit creates probe (2).psd: probe.psd would clash with Probe.PSD', async () => {
    await press(page, app, 'Control+i');
    await settle(appView(page), app);
    await addLayerAndSave();
    id = await expectCreated(page, folder, SAVED, Object.keys(originals));
    first = await folder.get(SAVED);
    expect(first.subarray(0, 4).toString('latin1'), 'a PSD').toBe('8BPS');
    await expectUnchanged(folder, originals);
  });

  await test.step('a second save replaces probe (2).psd, and Nextcloud keeps a version', async () => {
    await addLayerAndSave();
    await expectReplaced(page, folder, SAVED, id, first, [...Object.keys(originals), SAVED]);
    await expectUnchanged(folder, originals);
  });

  await test.step('Quick Export as PNG becomes a new file and never replaces the PNG', async () => {
    const before = await folder.names();
    await search('Quick Export as PNG');
    const exported = await expectExported(page, folder, before, SAVED);
    expect(exported).toBe('probe (2).png');
    expect((await folder.get(exported)).subarray(0, 8).toString('latin1'), 'a PNG').toBe(PNG_SIGNATURE);
    await expectUnchanged(folder, originals);
  });

  expect(downloads, 'browser downloads').toEqual([]);
});

// A native VectorCraft file (vectorcraft.spec.ts): JSON, gzip-compressed if the user chose so,
// possibly followed by binary data after a NUL byte. Whether it holds a group (Ctrl+G).
const MARKER = 'CRAFTSUITE-PROBE-7f3a';
function vectorcraftHasGroup(bytes: Buffer): boolean {
  const unpacked = bytes.subarray(0, 2).equals(Buffer.from([0x1f, 0x8b])) ? gunzipSync(bytes) : bytes;
  const end = unpacked.indexOf(0);
  const json = unpacked.subarray(0, end < 0 ? unpacked.length : end).toString('utf8');
  expect((JSON.parse(json) as { format?: string }).format, 'the native format').toBe('vectorcraft');
  expect(json.includes(MARKER), 'the opened drawing (marker)').toBe(true);
  return /"type": ?"group"/.test(json);
}

test('vectorcraft: an opened SVG is saved as probe.vectorcraft next to it, later saves replace that file', async ({ page, request }) => {
  const originals = { 'probe.svg': fixture('vectorcraft/probe.svg') };
  const folder = await newFolder(request, originals);
  await login(page);
  const downloads = trackDownloads(page);
  const app = await openEditor(page, await folder.fileId('probe.svg'), 'vectorcraft');
  const SAVED = 'probe.vectorcraft';

  // Select all, then Group (Ctrl+G) or Ungroup (Ctrl+Shift+G): an edit that shows in the file.
  const edit = async (shortcut: string) => {
    await test.step(`ui: select all, ${shortcut}`, async () => {
      await press(page, app, 'Control+a');
      await appFrames(app, 3);
      await press(page, app, shortcut);
      await settle(appView(page), app);
    });
  };

  // The first Ctrl+S asks with VectorCraft's Save As dialog, which suggests probe.vectorcraft and
  // has the focus in its name field (eframe's hidden <input> in the app frame); Enter confirms.
  const firstSave = async () => {
    await test.step('ui: Ctrl+S, Enter in the Save As dialog', async () => {
      await press(page, app, 'Control+s');
      await expect.poll(() => app.evaluate(() => document.activeElement?.tagName === 'INPUT'),
        { message: 'Ctrl+S opened the Save As dialog', timeout: 10_000 }).toBe(true);
      await settle(appView(page), app);
      await page.keyboard.press('Enter');
    });
  };

  let first: Buffer = Buffer.alloc(0);
  let id = 0;

  await test.step('Ctrl+S and Enter in the Save As dialog create probe.vectorcraft next to the SVG', async () => {
    await edit('Control+g');
    await firstSave();
    id = await expectCreated(page, folder, SAVED, Object.keys(originals));
    first = await folder.get(SAVED);
    expect(vectorcraftHasGroup(first), 'the edit (a group)').toBe(true);
    await expectUnchanged(folder, originals);
  });

  await test.step('a second Ctrl+S, without a dialog, replaces probe.vectorcraft', async () => {
    await edit('Control+Shift+g');
    await press(page, app, 'Control+s');
    const second = await expectReplaced(page, folder, SAVED, id, first, [...Object.keys(originals), SAVED]);
    expect(vectorcraftHasGroup(second), 'the edit (ungrouped)').toBe(false);
    await expectUnchanged(folder, originals);
  });

  expect(downloads, 'browser downloads').toEqual([]);
});

// The pages of a DesignCraft package (designcraft.spec.ts): a zip whose first entry, stored, is
// 'mimetype', and whose document.json lists the spreads with their pages.
function designcraftPages(bytes: Buffer): number {
  const nameLength = bytes.readUInt16LE(26);
  expect(bytes.toString('latin1', 30, 30 + nameLength), 'a zip starting with mimetype').toBe('mimetype');
  const start = 30 + nameLength + bytes.readUInt16LE(28);
  expect(bytes.toString('latin1', start, start + bytes.readUInt32LE(18)), 'a DesignCraft package').toBe('application/vnd.designcraft+zip');
  const doc = JSON.parse(strFromU8(unzipSync(bytes)['document.json'])) as { spreads: { pages: unknown[] }[] };
  return doc.spreads.reduce((n, s) => n + s.pages.length, 0);
}

test('designcraft: an opened IDML is saved as from-indesign.designcraft next to it, later saves replace that file', async ({ page, request }) => {
  const originals = { 'from-indesign.idml': fixture('designcraft/from-indesign.idml') };
  const folder = await newFolder(request, originals);
  await login(page);
  const downloads = trackDownloads(page);
  const app = await openEditor(page, await folder.fileId('from-indesign.idml'), 'designcraft');
  const SAVED = 'from-indesign.designcraft';

  // Layout > Pages > Insert Pages… (Ctrl+Shift+P), confirmed with its default of one page.
  const insertPage = async () => {
    await test.step('ui: insert a page (Control+Shift+P, then Enter)', async () => {
      await press(page, app, 'Control+Shift+P');
      await settle(appView(page), app);
      await page.keyboard.press('Enter');
      await settle(appView(page), app);
    });
  };

  let first: Buffer = Buffer.alloc(0);
  let id = 0;

  await test.step('Ctrl+S creates from-indesign.designcraft next to the IDML', async () => {
    await press(page, app, 'Control+s');
    id = await expectCreated(page, folder, SAVED, Object.keys(originals));
    first = await folder.get(SAVED);
    expect(designcraftPages(first), 'the IDML\'s one page').toBe(1);
    await expectUnchanged(folder, originals);
  });

  await test.step('a save after an edit replaces from-indesign.designcraft', async () => {
    await insertPage();
    await press(page, app, 'Control+s');
    const second = await expectReplaced(page, folder, SAVED, id, first, [...Object.keys(originals), SAVED]);
    expect(designcraftPages(second), 'the inserted page').toBe(2);
    await expectUnchanged(folder, originals);
  });

  await test.step('Export Page as PNG (Ctrl+E) becomes a new file', async () => {
    const before = await folder.names();
    await press(page, app, 'Control+e');
    const exported = await expectExported(page, folder, before, SAVED);
    expect(exported).toMatch(/^from-indesign-p\d+\.png$/);
    expect((await folder.get(exported)).subarray(0, 8).toString('latin1'), 'a PNG').toBe(PNG_SIGNATURE);
    await expectUnchanged(folder, originals);
  });

  expect(downloads, 'browser downloads').toEqual([]);
});

// WordCraft's typing (wordcraft.spec.ts): at the caret, which is at the start of the text after
// an open.
async function typeText(page: Page, app: Frame, text: string) {
  await test.step(`ui: type "${text}"`, async () => {
    await focusCanvas(app);
    await page.keyboard.type(text, { delay: 10 });
    await appFrames(app, 3);
  });
}

// A Word document as WordCraft saves it (wordcraft.spec.ts): the opened text (MARKER, from
// fixtures/wordcraft/make-fixtures.mjs) with the texts typed into it, written by WordCraft.
const WORD_MARKER = 'CRAFTSUITE-PROBE-wc01';
function expectWordCraftSave(bytes: Buffer, ...typed: string[]) {
  expect(bytes.subarray(0, 4).toString('latin1'), 'a zip package').toBe('PK\x03\x04');
  const files = unzipSync(bytes);
  const part = (name: string) => (files[name] ? strFromU8(files[name]) : '');
  expect(part('[Content_Types].xml'), 'a Word document').toContain('wordprocessingml.document.main+xml');
  const text = part('word/document.xml').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  expect(text, 'the opened document\'s text').toContain(WORD_MARKER);
  for (const t of typed) expect(text, 'the edit').toContain(t);
  expect(/<Application>([^<]*)</.exec(part('docProps/app.xml'))?.[1], 'written by WordCraft').toBe('WordCraft');
}

test('wordcraft: an opened .docx Word wrote is saved as a copy next to it, later saves replace the copy', async ({ page, request }) => {
  const ORIGINAL = 'from-word.docx';
  const originals = { [ORIGINAL]: fixture('wordcraft/from-word.docx') };
  const folder = await newFolder(request, originals);
  await login(page);
  const downloads = trackDownloads(page);
  const app = await openEditor(page, await folder.fileId(ORIGINAL), 'wordcraft');

  // From 0.19.0 on WordCraft brings up Get the Missing Fonts for this file (it uses Aptos), and
  // the box keeps the keys until it is closed: Escape, as in wordcraft.spec.ts (closeFontNotice).
  // The box comes some frames after the open, once the picture has settled; WordCraft blinks its
  // caret while its page has the focus, so the focus goes to the Nextcloud page first.
  await test.step('ui: close Get the Missing Fonts if it is open (Escape)', async () => {
    await appFrames(app, 3);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await settle(appView(page), app);
    await press(page, app, 'Escape');
    await appFrames(app, 3);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await settle(appView(page), app);
  });

  // Typing, then Ctrl+S (WordCraft's shortcut, wordcraft.spec.ts): WordCraft saves under the
  // opened name, but drops what it does not model, so the save must not replace Word's file.
  const editAndSave = async (text: string) => {
    await typeText(page, app, text);
    await press(page, app, 'Control+s');
  };

  let copy = '';
  let first: Buffer = Buffer.alloc(0);
  let id = 0;

  await test.step('the first Ctrl+S after an edit becomes a new file next to the original, which the name label shows', async () => {
    await editAndSave('EDIT1 ');
    copy = 'from-word (2).docx'; // the first free name
    await expect(status(page)).toHaveText(`Saved as ${copy} next to the original. Later saves go there.`, { timeout: SAVE_TIMEOUT });
    await expect(nameLabel(page), 'the name label shows the file saves go to').toHaveText(copy);
    expect(await folder.names(), 'the original and one copy').toEqual([ORIGINAL, copy].sort());
    first = await folder.get(copy);
    expectWordCraftSave(first, 'EDIT1');
    id = await folder.fileId(copy);
    await expectUnchanged(folder, originals);
    await folder.untilNextSecond(copy); // so that the next save keeps this one as a version
  });

  await test.step('a second Ctrl+S after another edit replaces that copy', async () => {
    await editAndSave('EDIT2 ');
    await expect(status(page)).toHaveText(`Saved ${copy}`, { timeout: SAVE_TIMEOUT });
    await expect(nameLabel(page), 'the name label still shows the copy').toHaveText(copy);
    const second = await folder.get(copy);
    expect(second.equals(first), `${copy} holds the new save`).toBe(false);
    expectWordCraftSave(second, 'EDIT1', 'EDIT2');
    expect(await folder.fileId(copy), `${copy} replaced in place, not deleted and created again`).toBe(id);
    expect(await folder.versions(id), `older versions of ${copy}`).toBeGreaterThanOrEqual(1);
    expect(await folder.names(), 'the original and one copy').toEqual([ORIGINAL, copy].sort());
    await expectUnchanged(folder, originals);
  });

  expect(downloads, 'browser downloads').toEqual([]);
});
