import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cache from '@actions/cache';
import * as core from '@actions/core';
import * as tc from '@actions/tool-cache';
import { assetUrl } from './github.js';
import { type Platform } from './platform.js';

export type BinarySource = 'tool-cache' | 'actions-cache' | 'download';

export interface Installed {
  /** The directory holding the binary; it goes on PATH. */
  dir: string;
  /** The binary itself. */
  binary: string;
  source: BinarySource;
}

/** The key of the cross-runner binary cache. */
export function binaryCacheKey(version: string, platform: Platform): string {
  return `setup-xmas-bin-v1-${version}-${platform.target}`;
}

/**
 * Put `xmas` <version> for this platform in the runner's tool cache and return where it is.
 *
 * The tool cache is looked at first (a self-hosted runner keeps it between jobs), then the
 * actions cache (shared by every runner of the repository), and only then the release itself,
 * whose archive is checked against the release's SHA256SUMS before anything is unpacked.
 */
export async function installXmas(version: string, platform: Platform): Promise<Installed> {
  const found = tc.find('xmas', version, platform.arch);
  if (found) {
    core.info(`xmas ${version} found in the tool cache: ${found}`);
    return { dir: found, binary: path.join(found, platform.binaryName), source: 'tool-cache' };
  }

  // The cached directory must sit at the same path on every runner that restores it.
  const staging = path.join(runnerTemp(), 'setup-xmas', `xmas-${version}-${platform.target}`);
  const key = binaryCacheKey(version, platform);
  let source: BinarySource = 'download';

  if (cache.isFeatureAvailable()) {
    try {
      const hit = await cache.restoreCache([staging], key);
      if (hit && fs.existsSync(path.join(staging, platform.binaryName))) {
        core.info(`xmas ${version} restored from the actions cache (key ${key})`);
        source = 'actions-cache';
      }
    } catch (error) {
      core.warning(`setup-xmas: restoring the binary cache failed, downloading instead: ${(error as Error).message}`);
    }
  }

  if (source === 'download') {
    await download(version, platform, staging);
    if (cache.isFeatureAvailable()) {
      try {
        await cache.saveCache([staging], key);
        core.info(`xmas ${version} saved to the actions cache (key ${key})`);
      } catch (error) {
        // Most often another job of the same run saved it first.
        core.info(`setup-xmas: did not save the binary cache: ${(error as Error).message}`);
      }
    }
  }

  const dir = await tc.cacheDir(staging, 'xmas', version, platform.arch);
  const binary = path.join(dir, platform.binaryName);
  if (process.platform !== 'win32') fs.chmodSync(binary, 0o755);
  return { dir, binary, source };
}

async function download(version: string, platform: Platform, staging: string): Promise<void> {
  const tag = `v${version}`;
  const stem = `xmas-${tag}-${platform.target}`;
  const asset = `${stem}${platform.archiveExt}`;

  core.info(`Downloading ${asset}`);
  const archive = await fetch(tag, asset, version);
  const sums = await fetch(tag, 'SHA256SUMS', version);

  const expected = parseSums(fs.readFileSync(sums, 'utf8')).get(asset);
  if (!expected) {
    throw new Error(`setup-xmas: SHA256SUMS of ${tag} has no entry for ${asset}; refusing to install it.`);
  }
  const actual = await sha256(archive);
  if (actual !== expected) {
    throw new Error(
      `setup-xmas: checksum mismatch for ${asset}: SHA256SUMS says ${expected}, the download is ${actual}.`,
    );
  }
  core.info(`sha256 ${actual} matches SHA256SUMS`);

  const extracted =
    platform.archiveExt === '.zip' ? await tc.extractZip(archive) : await tc.extractTar(archive);
  const binary = findBinary(extracted, stem, platform.binaryName);

  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  fs.copyFileSync(binary, path.join(staging, platform.binaryName));
}

async function fetch(tag: string, asset: string, version: string): Promise<string> {
  try {
    return await tc.downloadTool(assetUrl(tag, asset));
  } catch (error) {
    if (error instanceof tc.HTTPError && error.httpStatusCode === 404) {
      throw new Error(
        `setup-xmas: ${assetUrl(tag, asset)} does not exist. Is ${version} a released version of Xmas.JS? ` +
          `See https://github.com/0xfe-project/Xmas.JS/releases`,
      );
    }
    throw error;
  }
}

/** Parse `sha256sum` output: `<hex>  <name>` (or `<hex> *<name>`), one per line. */
export function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (match) sums.set(match[2], match[1].toLowerCase());
  }
  return sums;
}

function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

/** The archive holds `<stem>/xmas`; fall back to the archive root in case that ever changes. */
function findBinary(extracted: string, stem: string, name: string): string {
  for (const candidate of [path.join(extracted, stem, name), path.join(extracted, name)]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`setup-xmas: the archive has no ${stem}/${name}.`);
}

function runnerTemp(): string {
  const temp = process.env.RUNNER_TEMP;
  if (!temp) throw new Error('setup-xmas: RUNNER_TEMP is not set; this action only runs inside GitHub Actions.');
  return temp;
}
