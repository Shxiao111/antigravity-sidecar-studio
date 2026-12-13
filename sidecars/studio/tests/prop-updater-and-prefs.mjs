import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as zlib from 'node:zlib';

import {
  buildWorkspaceKey,
  TabSessionStore,
} from '../lib/tab-sessions.mjs';
import {
  DEFAULT_UI_PREFS,
  normalizeStoredUiPrefs,
  UiPrefsStore,
  VALID_FILE_ICON_STYLES,
  VALID_PRISM_VARIANTS,
  VALID_UI_MOTIONS,
  VALID_UI_SKINS,
  validateUiPrefsPatch,
} from '../lib/ui-prefs.mjs';
import {
  compareSemver,
  computeCrc32,
  extractSha256FromBody,
  extractZipSafely,
  normalizeVersion,
  parseRepoSlug,
  parseSha256Sums,
} from '../lib/updater.mjs';
import { Arb, createSuiteRunner } from './pbt-engine.mjs';

function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data || '', 'utf8');
    const method = e.method ?? 0;
    const comp = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const crc = e.crcOverride ?? computeCrc32(raw);
    const uncompSize = e.uncompOverride ?? raw.length;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(crc >>> 0, 14);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lfh, nameBuf, comp);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(crc >>> 0, 16);
    cdh.writeUInt32LE(comp.length, 20);
    cdh.writeUInt32LE(uncompSize, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(((e.unixMode ?? 0o100644) << 16) >>> 0, 38);
    cdh.writeUInt32LE(offset, 42);
    centrals.push(cdh, nameBuf);

    offset += 30 + nameBuf.length + comp.length;
  }

  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, cdBuf, eocd]);
}

export async function runUpdaterAndPrefsProperties(baseSeed) {
  const suite = createSuiteRunner('updater-and-prefs', baseSeed);
  const tmp = mkdtempSync(join(tmpdir(), 'pbt-upd-'));

  try {
    const semverArb = Arb.record({
      v: Arb.bool(0.3),
      maj: Arb.int(0, 20),
      min: Arb.int(0, 20),
      pat: Arb.int(0, 20),
      pre: Arb.oneOf(
        Arb.constant(''),
        Arb.elements(['alpha', 'beta.1', 'beta.2', 'beta.10', 'rc.1', '9007199254740993'])
      ),
      build: Arb.oneOf(Arb.constant(''), Arb.constant('+build.1')),
    }).map(({ v, maj, min, pat, pre, build }) =>
      `${v ? 'v' : ''}${maj}.${min}.${pat}${pre ? `-${pre}` : ''}${build}`
    );

    const anyVerArb = Arb.frequency(
      [4, semverArb],
      [1, Arb.elements(['1.15', '1.2', 'draft', 'nightly-2026', '', 'v0', '1.0.0.0'])]
    );

    // 1. CE1: compareSemver strict weak order (irreflexivity, antisymmetry, transitivity)
    suite.forAll(
      'CE1: compareSemver is a strict weak order across all valid & invalid version triples',
      Arb.tuple(anyVerArb, anyVerArb, anyVerArb),
      ([a, b, c]) => {
        assert.equal(compareSemver(a, a), 0);
        const ab = Math.sign(compareSemver(a, b)) || 0;
        const ba = Math.sign(compareSemver(b, a)) || 0;
        assert.equal(ab, ba === 0 ? 0 : -ba);
        const bc = Math.sign(compareSemver(b, c));
        const ac = Math.sign(compareSemver(a, c));
        if (ab >= 0 && bc >= 0) {
          assert.ok(ac >= 0, `Transitivity violated: ${a}, ${b}, ${c}`);
        }
        if (ab <= 0 && bc <= 0) {
          assert.ok(ac <= 0, `Transitivity violated: ${a}, ${b}, ${c}`);
        }
      },
      { runs: 1000 }
    );

    suite.forAll(
      'compareSemver ignores v-prefix and +build metadata, and compares large numeric prereleases exactly',
      Arb.tuple(Arb.int(0, 9), Arb.int(0, 9), Arb.int(0, 9)),
      ([x, y, z]) => {
        const raw = `${x}.${y}.${z}`;
        assert.equal(compareSemver(`v${raw}+meta`, raw), 0);
        assert.equal(normalizeVersion(` V${raw} `), raw);
        assert.ok(compareSemver('1.0.0-9007199254740993', '1.0.0-9007199254740992') > 0);
      },
      { runs: 200 }
    );

    // 2. CRC-32 agreement & single-bit flip detection
    suite.forAll(
      'computeCrc32 matches zlib.crc32 and detects every single-bit mutation',
      Arb.bytes(1, 128),
      (buf) => {
        const crc = computeCrc32(buf);
        assert.equal(crc, zlib.crc32(buf) >>> 0);
        const mutated = Buffer.from(buf);
        mutated[0] ^= 1;
        assert.notEqual(computeCrc32(mutated), crc);
      },
      { runs: 300 }
    );

    // 3. extractZipSafely round-trip & adversarial rejection
    suite.forAll(
      'extractZipSafely round-trips valid STORED/DEFLATE trees and rejects unsafe entries',
      Arb.tuple(
        Arb.array(
          Arb.record({
            name: Arb.safeName(1, 8),
            data: Arb.bytes(0, 120),
            method: Arb.elements([0, 8]),
          }),
          { minLen: 1, maxLen: 5 }
        ),
        Arb.nat(100000)
      ),
      ([files, id]) => {
        const unique = [];
        const seen = new Set();
        for (const f of files) {
          if (seen.has(f.name)) continue;
          seen.add(f.name);
          unique.push(f);
        }
        const zipPath = join(tmp, `ok_${id}.zip`);
        const dest = join(tmp, `out_${id}`);
        const zipBuf = buildZip(
          unique.map((f) => ({
            name: `antigravity-sidecar-studio/${f.name}.txt`,
            data: f.data,
            method: f.method,
          }))
        );
        writeFileSync(zipPath, zipBuf);
        const res = extractZipSafely(zipPath, dest);
        assert.equal(res.extractedFiles, unique.length);
        for (const f of unique) {
          assert.equal(Buffer.compare(readFileSync(join(dest, `${f.name}.txt`)), f.data), 0);
        }
        rmSync(zipPath, { force: true });
        rmSync(dest, { recursive: true, force: true });
      },
      { runs: 60 }
    );

    suite.forAll(
      'extractZipSafely blocks Zip-Slip, symlinks, bad CRC, and Zip Bomb limits',
      Arb.elements([
        { name: '../evil.txt', data: 'x' },
        { name: 'antigravity-sidecar-studio/../../evil.txt', data: 'x' },
        { name: '/abs.txt', data: 'x' },
        { name: 'C:/win.txt', data: 'x' },
        { name: 'antigravity-sidecar-studio\\back.txt', data: 'x' },
        { name: 'antigravity-sidecar-studio/link.txt', data: 'x', unixMode: 0o120777 },
        { name: 'antigravity-sidecar-studio/badcrc.txt', data: 'hello', crcOverride: 0x12345678 },
        { name: 'antigravity-sidecar-studio/bomb.txt', data: 'hello', uncompOverride: 9999999 },
        { name: 'wrong-root/file.txt', data: 'x' },
      ]),
      (badEntry) => {
        const zipPath = join(tmp, 'bad.zip');
        const dest = join(tmp, 'bad-out');
        writeFileSync(zipPath, buildZip([badEntry]));
        assert.throws(() => extractZipSafely(zipPath, dest, { maxTotalBytes: 1024 }));
        rmSync(zipPath, { force: true });
        rmSync(dest, { recursive: true, force: true });
      },
      { runs: 45 }
    );

    // 4. CE4: parseSha256Sums & extractSha256FromBody & parseRepoSlug
    suite.forAll(
      'CE4: parseSha256Sums requires non-empty matching assetName and normalizes hex lowercase',
      Arb.tuple(
        Arb.string({ minLen: 64, maxLen: 64, chars: '0123456789abcdefABCDEF' }),
        Arb.safeName(1, 10)
      ),
      ([hex, name]) => {
        const asset = `${name}.zip`;
        const sums = `${hex}  dist/${asset}\n`;
        assert.equal(parseSha256Sums(sums, asset), hex.toLowerCase());
        assert.equal(parseSha256Sums(sums, ''), '');
        assert.equal(parseSha256Sums(sums, 'other.zip'), '');
        assert.equal(extractSha256FromBody(`SHA-256: \`${hex}\``), hex.toLowerCase());
        assert.equal(parseRepoSlug({ repository: 'https://github.com/a/b.git' }).slug, 'a/b');
      },
      { runs: 200 }
    );

    // 5. UI Prefs validation, idempotence & prototype pollution immunity
    suite.forAll(
      'normalizeStoredUiPrefs is idempotent, total, and immune to prototype pollution',
      Arb.oneOf(
        Arb.constant(null),
        Arb.constant([]),
        Arb.constant('bad'),
        Arb.record({
          skin: Arb.elements([...VALID_UI_SKINS, 'bad', 1]),
          prismVariant: Arb.elements([...VALID_PRISM_VARIANTS, 'bad']),
          motion: Arb.elements([...VALID_UI_MOTIONS, 'turbo']),
          fileIconStyle: Arb.elements([...VALID_FILE_ICON_STYLES, 'colorful', null, undefined]),
          chromeCollapsed: Arb.elements([true, false, 'true', 1]),
          treeCollapsed: Arb.elements([true, false, 'true', 1, null, undefined]),
          mdFontSize: Arb.elements([11, 12, 14, 24, 25, 14.5, '14']),
        })
      ),
      (raw) => {
        const n1 = normalizeStoredUiPrefs(raw);
        const n2 = normalizeStoredUiPrefs(n1);
        assert.deepEqual(n1, n2);
        assert.ok(VALID_UI_SKINS.has(n1.skin));
        assert.ok(VALID_PRISM_VARIANTS.has(n1.prismVariant));
        assert.ok(VALID_UI_MOTIONS.has(n1.motion));
        assert.equal(n1.fileIconStyle, raw?.fileIconStyle === 'classic' ? 'classic' : 'material');
        assert.equal(typeof n1.chromeCollapsed, 'boolean');
        assert.equal(n1.treeCollapsed, raw?.treeCollapsed === true);
        assert.ok(Number.isInteger(n1.mdFontSize) && n1.mdFontSize >= 12 && n1.mdFontSize <= 24);
      },
      { runs: 300 }
    );

    suite.forAll(
      'validateUiPrefsPatch rejects unknown keys (including __proto__) and out-of-range values',
      Arb.elements([
        JSON.parse('{"__proto__":{"polluted":true}}'),
        { constructor: {} },
        { mdFontSize: 11 },
        { mdFontSize: 25 },
        { mdFontSize: 14.2 },
        { chromeCollapsed: 'true' },
        { treeCollapsed: 'true' },
        { treeCollapsed: 1 },
        { treeCollapsed: null },
        { skin: 'unknown' },
        { fileIconStyle: 'colorful' },
        [],
        null,
      ]),
      (badPatch) => {
        assert.throws(() => validateUiPrefsPatch(badPatch), (e) =>
          e.status === 400 && (!Object.hasOwn(badPatch ?? {}, 'treeCollapsed') || e.message === 'Invalid treeCollapsed value')
        );
        assert.equal(({}).polluted, undefined);
      },
      { runs: 60 }
    );

    const prefsDir = join(tmp, 'prefs');
    mkdirSync(prefsDir, { recursive: true });
    const store = new UiPrefsStore({ dataDir: prefsDir });
    writeFileSync(store.getFilePath(), '', 'utf8');
    assert.deepEqual(store.load(), DEFAULT_UI_PREFS);
    writeFileSync(store.getFilePath(), '{corrupt', 'utf8');
    assert.deepEqual(store.load(), DEFAULT_UI_PREFS);

    const tabsDir = join(tmp, 'tabs');
    mkdirSync(tabsDir, { recursive: true });
    const tabStore = new TabSessionStore({ dataDir: tabsDir, maxTabs: 5, maxWorkspaces: 4 });
    suite.forAll(
      'TabSessionStore preserves permutation-invariant workspace keys, dedupe, and caps',
      Arb.record({
        roots: Arb.array(Arb.elements(['/ws/alpha', '/ws/beta/', '/ws/gamma', '/ws/delta']), { minLen: 1, maxLen: 3 }),
        tabs: Arb.array(
          Arb.elements([
            '/ws/alpha/a.md',
            '/ws/alpha/b.md',
            '/ws/alpha/c.md',
            '/ws/alpha/d.md',
            '/ws/alpha/e.md',
            '/ws/alpha/f.md',
            '/ws/beta/x.md',
          ]),
          { minLen: 0, maxLen: 8 }
        ),
        pickActive: Arb.elements([true, false]),
      }),
      ({ roots, tabs, pickActive }) => {
        const reversed = [...roots].reverse();
        assert.equal(buildWorkspaceKey(roots), buildWorkspaceKey(reversed));
        const activePath = tabs.length && pickActive ? tabs[0] : '/elsewhere/missing.md';
        const saved = tabStore.save(roots, { tabs, activePath });
        assert.ok(saved.tabs.length <= 5);
        assert.equal(new Set(saved.tabs).size, saved.tabs.length);
        if (saved.activePath) assert.ok(saved.tabs.includes(saved.activePath));
        const loaded = tabStore.get(reversed);
        assert.equal(loaded.found, true);
        assert.deepEqual(loaded.tabs, saved.tabs);
        assert.equal(loaded.activePath, saved.activePath);
      },
      { runs: 60 }
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  return suite.summary();
}
