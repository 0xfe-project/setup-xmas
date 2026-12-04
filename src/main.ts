import * as path from 'node:path';
import * as core from '@actions/core';
import { restoreDeps } from './deps.js';
import { listReleases } from './github.js';
import { installXmas, parseVariant } from './install.js';
import { detectPlatform } from './platform.js';
import { parseVersionRequest, pickVersion, readVersionFile, releaseVersions } from './version.js';

async function resolveVersion(): Promise<string> {
  let spec = core.getInput('xmas-version') || 'latest';
  const file = core.getInput('xmas-version-file');
  if (file) {
    const fromFile = readVersionFile(path.resolve(process.env.GITHUB_WORKSPACE ?? '.', file));
    if (spec !== 'latest') {
      core.warning(`setup-xmas: both xmas-version (${spec}) and xmas-version-file are set; using ${file} (${fromFile}).`);
    }
    core.info(`${file} asks for xmas ${fromFile}`);
    spec = fromFile;
  }

  const request = parseVersionRequest(spec);
  // An exact version needs no API call: the release URL is known, and a missing one is a 404.
  if (request.kind === 'exact') return request.version;

  const versions = releaseVersions(await listReleases(core.getInput('token')));
  const version = pickVersion(request, versions);
  if (!version) {
    throw new Error(
      `setup-xmas: no release of Xmas.JS matches "${spec}". Published: ${versions.slice(0, 10).join(', ') || 'none'}.`,
    );
  }
  core.info(`"${spec}" resolves to xmas ${version}`);
  return version;
}

async function run(): Promise<void> {
  const platform = detectPlatform();
  const variant = parseVariant(core.getInput('variant'));
  const version = await resolveVersion();

  const installed = await installXmas(version, platform, variant);
  core.addPath(installed.dir);
  core.setOutput('xmas-version', version);
  core.setOutput('xmas-path', installed.binary);
  core.setOutput('binary-cache-hit', String(installed.source !== 'download'));
  core.setOutput('binary-source', installed.source);
  core.setOutput('variant', variant);
  core.info(`xmas ${version} (${platform.target}, ${variant}) is at ${installed.binary}, from ${installed.source}`);

  let hit = false;
  if (core.getBooleanInput('cache')) {
    hit = await restoreDeps(core.getInput('cache-dependency-path') || '**/xmas.lock', platform);
  }
  core.setOutput('cache-hit', String(hit));
}

run().catch((error: unknown) => core.setFailed(error instanceof Error ? error.message : String(error)));
