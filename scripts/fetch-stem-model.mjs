#!/usr/bin/env node
/**
 * Installs the stem-separation model (htdemucs, 4 stems, ONNX, ~174 MB) into public/models/.
 *
 * The weights come from the npm package `demucs@1.0.0` (bakkot/demucs-js), fetched from the npm
 * registry and verified against pinned hashes. After this one download NEXUS DJ separates stems
 * fully offline. Safe to re-run: it does nothing when the model is already in place.
 *
 * Usage: npm run stems:model            (also runs automatically after `npm install`)
 *        npm run stems:model -- --force  (re-download)
 * Set NEXUS_SKIP_STEM_MODEL=1 to skip the automatic download.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const TARBALL = 'https://registry.npmjs.org/demucs/-/demucs-1.0.0.tgz';
const TARBALL_SHA512 = 'c6D0GHEnQz/1zdRQNLy1uCZdCByPnKHcYOs4a3VuMgrYNF7V2PgNQ1fQavue1DE40ow3xD7RWz92RxdWQNFTMw==';
const MODEL_SHA256 = 'da9e5101ee0804d04933974b59d8aae9c862e80e14f2f24e7c74cae76bdbe748';
const ENTRY = 'package/htdemucs.onnx';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'models', 'htdemucs.onnx');
const force = process.argv.includes('--force');
const fromPostinstall = process.argv.includes('--postinstall');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function untarEntry(tar, name) {
  for (let off = 0; off + 512 <= tar.length;) {
    const header = tar.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const fname = header.toString('utf8', 0, 100).replace(/\0.*$/s, '');
    const prefix = header.toString('utf8', 345, 500).replace(/\0.*$/s, '');
    const full = prefix ? `${prefix}/${fname}` : fname;
    const size = parseInt(header.toString('utf8', 124, 136).replace(/\0.*$/s, '').trim() || '0', 8);
    const start = off + 512;
    if (full === name) return tar.subarray(start, start + size);
    off = start + Math.ceil(size / 512) * 512;
  }
  return null;
}

async function main() {
  if (process.env.NEXUS_SKIP_STEM_MODEL && fromPostinstall) return;
  if (!force && existsSync(out) && statSync(out).size > 100e6) {
    if (sha256(readFileSync(out)) === MODEL_SHA256) { console.log('[stems] model already installed:', out); return; }
    console.log('[stems] existing model file does not match, re-downloading');
  }
  console.log(`[stems] downloading the stem separation model (~98 MB download, 174 MB on disk) from ${TARBALL}`);
  const res = await fetch(TARBALL);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${TARBALL}`);
  const tgz = Buffer.from(await res.arrayBuffer());
  const integrity = createHash('sha512').update(tgz).digest('base64');
  if (integrity !== TARBALL_SHA512) throw new Error('downloaded package failed its integrity check');
  const model = untarEntry(gunzipSync(tgz), ENTRY);
  if (!model) throw new Error(`${ENTRY} not found in the package`);
  if (sha256(model) !== MODEL_SHA256) throw new Error('model file hash mismatch');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out + '.part', model);
  renameSync(out + '.part', out);
  console.log(`[stems] installed ${out} (${(model.length / 1e6).toFixed(0)} MB)`);
}

main().catch((e) => {
  console.error(`[stems] could not install the model: ${e.message}`);
  console.error('[stems] NEXUS DJ still works; stems stay off until you run "npm run stems:model" with internet access.');
  // never fail `npm install` because of the optional model
  process.exit(fromPostinstall ? 0 : 1);
});
