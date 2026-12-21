#!/usr/bin/env node
// Generates the Tauri v2 updater manifest (`latest.json`) for a GitHub release.
//
// The v2 CLI signs each bundle (writing `<asset>.sig`) but no longer writes
// `latest.json`, so the configured endpoint
// `releases/latest/download/latest.json` 404s and no client can update. Run
// this against a directory that holds the release's assets, then upload the
// result as the `latest.json` release asset.
//
//   node scripts/generate-latest-json.mjs \
//     --assets release-assets --version 5.0.2 --tag v5.0.2 \
//     --repo Beaver-Notes/Beaver-Notes --out release-assets/latest.json
//
// Pass `--require-complete true` when publishing an updater manifest: any missing
// platform archive or signature aborts instead of writing a partial manifest.

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Keys the updater plugin looks up: `<os>-<arch>`, after trying the
// installer-suffixed form (`linux-x86_64-appimage`) it does not need here.
// `darwin` covers both arches with one universal bundle.
const PLATFORMS = [
  { target: 'darwin-aarch64', asset: /^Beaver\.Notes\.app\.tar\.gz$/ },
  { target: 'darwin-x86_64', asset: /^Beaver\.Notes\.app\.tar\.gz$/ },
  { target: 'windows-x86_64', asset: /_x64-setup\.exe$/ },
  { target: 'windows-aarch64', asset: /_arm64-setup\.exe$/ },
  { target: 'linux-x86_64', asset: /x86_64\.AppImage$/ },
  { target: 'linux-aarch64', asset: /aarch64\.AppImage$/ },
];

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key?.startsWith('--') || value === undefined) {
      throw new Error(`Invalid argument: ${key ?? ''}`);
    }
    args[key.slice(2)] = value;
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { assets: assetsDir, version, tag, repo } = args;
  if (!assetsDir || !version || !tag || !repo) {
    throw new Error(
      'Usage: generate-latest-json.mjs --assets <dir> --version <v> --tag <tag> --repo <owner/name> [--out <file>]',
    );
  }
  const out = args.out ?? join(assetsDir, 'latest.json');

  const files = readdirSync(assetsDir);
  const platforms = {};
  const skipped = [];

  for (const { target, asset } of PLATFORMS) {
    const name = files.find((file) => asset.test(file));
    if (!name) {
      skipped.push(`${target}: no asset`);
      continue;
    }
    let signature = '';
    try {
      signature = readFileSync(join(assetsDir, `${name}.sig`), 'utf8').trim();
    } catch {
      skipped.push(`${target}: no ${name}.sig`);
      continue;
    }
    if (!signature) {
      skipped.push(`${target}: empty ${name}.sig`);
      continue;
    }
    platforms[target] = {
      signature,
      url: `https://github.com/${repo}/releases/download/${tag}/${encodeURI(name)}`,
    };
  }

  for (const reason of skipped) console.warn(`[latest.json] skipped ${reason}`);

  if (args['require-complete'] === 'true' && skipped.length > 0) {
    throw new Error(`Refusing to write incomplete updater manifest: ${skipped.join('; ')}`);
  }

  if (Object.keys(platforms).length === 0) {
    throw new Error(
      `No updatable asset found in ${assetsDir} (looked for ${PLATFORMS.map((p) => p.asset).join(', ')})`,
    );
  }

  const manifest = {
    version: version.replace(/^v/, ''),
    pub_date: new Date().toISOString(),
    platforms,
  };
  writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(
    `[latest.json] ${out}: ${manifest.version}, ${Object.keys(platforms).join(', ')}`,
  );
}

try {
  main();
} catch (error) {
  console.error(`[latest.json] ${error.message}`);
  process.exit(1);
}
