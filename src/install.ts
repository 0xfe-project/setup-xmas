import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cache from '@actions/cache';
import * as core from '@actions/core';
import * as tc from '@actions/tool-cache';
import semver from 'semver';
import { assetUrl } from './github.js';
import { type Platform } from './platform.js';

export type BinarySource = 'tool-cache' | 'actions-cache' | 'download';

/**
 * The builds Xmas.JS releases.
 *
 * From v0.10.0-rc.17 every target is built three times:
 *   standalone   xmas-<tag>-<target>              everything: xmas:ffi, the bundler (`xmas bundle`) ...
 *   full-embed   xmas-full-embed-<tag>-<target>   all of the runtime, none of the tools
 *   small-embed  xmas-small-embed-<tag>-<target>  the smallest runtime: no FFI, sqlite, image or bundler
 *
 * Two older names stay valid:
 *   default      xmas-<tag>-<target>: the standalone build from rc.17 on, the plain build before it
 *   libc         xmas-libc-<tag>-<target>: the build with xmas:ffi (rc.5 on); from rc.17 on the
 *                same binary as full-embed
 */
export type Variant = 'default' | 'libc' | 'standalone' | 'full-embed' | 'small-embed';
export const VARIANTS: readonly Variant[] = ['default', 'libc', 'standalone', 'full-embed', 'small-embed'];

/** The first release built three ways (standalone, full-embed, small-embed). */
export const THREE_BUILDS_SINCE = '0.10.0-rc.17';

/** Read the `variant` input; anything but the known names is a mistake worth stopping for. */
export function parseVariant(input: string): Variant {
  const value = (input || 'default').trim().toLowerCase().replaceAll('_', '-');
  if ((VARIANTS as readonly string[]).includes(value)) return value as Variant;
  throw new Error(`setup-xmas: variant must be one of ${VARIANTS.map((v) => `"${v}"`).join(', ')}, not "${input}".`);
}

/** Whether `version` is a release that has the three builds. */
export function hasThreeBuilds(version: string): boolean {
  return semver.gte(version, THREE_BUILDS_SINCE);
}

/**
 * Refuse a build the release does not have before downloading anything: standalone, full-embed
 * and small-embed only exist from THREE_BUILDS_SINCE on. (Before it the `xmas-*` asset exists but
 * is not the standalone build, so a 404 would not catch that one.)
 */
export function checkVariant(version: string, variant: Variant): void {
  if ((variant === 'standalone' || variant === 'full-embed' || variant === 'small-embed') && !hasThreeBuilds(version)) {
    throw new Error(
      `setup-xmas: Xmas.JS ${version} predates the ${variant} build, which releases have from v${THREE_BUILDS_SINCE} on. ` +
        `Ask for a newer xmas-version, or use variant "default" or "libc".`,
    );
  }
}

/** The release asset's name without its extension. */
export function assetStem(tag: string, target: string, variant: Variant): string {
  switch (variant) {
    case 'libc':
      return `xmas-libc-${tag}-${target}`;
    case 'full-embed':
      return `xmas-full-embed-${tag}-${target}`;
    case 'small-embed':
      return `xmas-small-embed-${tag}-${target}`;
    default:
      return `xmas-${tag}-${target}`;
  }
}

/** The tool-cache name: different builds of one version must not find each other. */
export function toolName(variant: Variant): string {
  // standalone is the same asset as default; it shares its tool-cache entry and cache key.
  return variant === 'default' || variant === 'standalone' ? 'xmas' : `xmas-${variant}`;
}

export interface Installed {
  /** The directory holding the binary; it goes on PATH. */
  dir: string;
  /** The binary itself. */
  binary: string;
  source: BinarySource;
}

/** The key of the cross-runner binary cache. */
export function binaryCacheKey(version: string, platform: Platform, variant: Variant = 'default'): string {
  // The default build keeps the key it always had, so caches saved before variants existed still hit.
  const kind = variant === 'default' || variant === 'standalone' ? '' : `${variant}-`;
  return `setup-xmas-bin-v1-${kind}${version}-${platform.target}`;
}

/**
 * Put `xmas` <version> for this platform in the runner's tool cache and return where it is.
 *
 * The tool cache is looked at first (a self-hosted runner keeps it between jobs), then the
 * actions cache (shared by every runner of the repository), and only then the release itself,
 * whose archive is checked against the release's SHA256SUMS before anything is unpacked.
 */
export async function installXmas(
  version: string,
  platform: Platform,
  variant: Variant = 'default',
): Promise<Installed> {
  checkVariant(version, variant);
  const tool = toolName(variant);
  const found = tc.find(tool, version, platform.arch);
  if (found) {
    core.info(`${tool} ${version} found in the tool cache: ${found}`);
    return { dir: found, binary: path.join(found, platform.binaryName), source: 'tool-cache' };
  }

  // The cached directory must sit at the same path on every runner that restores it.
  const staging = path.join(runnerTemp(), 'setup-xmas', `${tool}-${version}-${platform.target}`);
  const key = binaryCacheKey(version, platform, variant);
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
    await download(version, platform, variant, staging);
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

  const dir = await tc.cacheDir(staging, tool, version, platform.arch);
  const binary = path.join(dir, platform.binaryName);
  if (process.platform !== 'win32') fs.chmodSync(binary, 0o755);
  return { dir, binary, source };
}

async function download(version: string, platform: Platform, variant: Variant, staging: string): Promise<void> {
  const tag = `v${version}`;
  const stem = assetStem(tag, platform.target, variant);
  const asset = `${stem}${platform.archiveExt}`;

  core.info(`Downloading ${asset}`);
  const archive = await fetch(tag, asset, version, variant);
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

async function fetch(tag: string, asset: string, version: string, variant: Variant = 'default'): Promise<string> {
  try {
    return await tc.downloadTool(assetUrl(tag, asset));
  } catch (error) {
    if (error instanceof tc.HTTPError && error.httpStatusCode === 404 && variant !== 'default' && variant !== 'standalone') {
      throw new Error(
        `setup-xmas: ${assetUrl(tag, asset)} does not exist. Either ${version} is not a released version of ` +
          `Xmas.JS, or it predates the ${variant} build. See https://github.com/0xfe-project/Xmas.JS/releases`,
      );
    }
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
