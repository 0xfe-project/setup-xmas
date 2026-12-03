import * as fs from 'node:fs';
import * as path from 'node:path';
import semver from 'semver';

/** What a release tag of Xmas.JS looks like: `vX.Y.Z` or `vX.Y.Z-rc.N`. */
const TAG = /^v(\d+\.\d+\.\d+(?:-rc\.\d+)?)$/;

export type VersionRequest =
  /** The newest stable release, or the newest pre-release while there is no stable one. */
  | { kind: 'latest' }
  /** The newest release of any kind, pre-releases included. */
  | { kind: 'rc' }
  /** One exact version, e.g. `0.10.0-rc.3`. */
  | { kind: 'exact'; version: string }
  /** A semver range, e.g. `^0.10.0` or `0.10.x`. */
  | { kind: 'range'; range: string };

/** Parse the `xmas-version` input (or what was read from `xmas-version-file`). */
export function parseVersionRequest(input: string): VersionRequest {
  const spec = input.trim();
  const lower = spec.toLowerCase();
  if (spec === '' || lower === 'latest' || lower === 'stable') return { kind: 'latest' };
  if (lower === 'rc' || lower === 'prerelease' || lower === 'pre-release' || lower === 'next') {
    return { kind: 'rc' };
  }
  const bare = spec.replace(/^v(?=\d)/, '');
  const exact = semver.valid(bare);
  if (exact) return { kind: 'exact', version: exact };
  const range = semver.validRange(bare);
  if (range) return { kind: 'range', range: bare };
  throw new Error(
    `setup-xmas: "${input}" is not a version setup-xmas understands. Use "latest", "rc", ` +
      `an exact version such as "0.10.0-rc.3" (a leading "v" is fine), or a semver range such as "^0.10.0".`,
  );
}

export interface Release {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
}

/** Turn the releases the API returned into versions, dropping drafts and unrecognised tags. */
export function releaseVersions(releases: Release[]): string[] {
  const versions: string[] = [];
  for (const release of releases) {
    if (release.draft) continue;
    const match = TAG.exec(release.tag_name);
    if (match) versions.push(match[1]);
  }
  return semver.rsort(versions);
}

/** Pick the version a request asks for out of the published ones; undefined if none fits. */
export function pickVersion(request: VersionRequest, versions: string[]): string | undefined {
  const sorted = semver.rsort([...versions]);
  switch (request.kind) {
    case 'exact':
      return sorted.find((v) => semver.eq(v, request.version));
    case 'rc':
      return sorted[0];
    case 'latest':
      return sorted.find((v) => semver.prerelease(v) === null) ?? sorted[0];
    case 'range':
      return (
        semver.maxSatisfying(sorted, request.range) ??
        semver.maxSatisfying(sorted, request.range, { includePrerelease: true }) ??
        undefined
      );
  }
}

/**
 * Read a version spec out of a file.
 *
 * - `package.json`: `devEngines.runtime` (an entry, or one of a list, whose `name` is `xmas`),
 *   then `engines.xmas`, then `packageManager` when it is `xmas@<version>`.
 * - `.tool-versions` (asdf / mise): the `xmas` line.
 * - anything else (`.xmas-version`, ...): the first line that is not empty or a `#` comment.
 */
export function readVersionFile(file: string): string {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`setup-xmas: cannot read xmas-version-file ${file}: ${(error as Error).message}`);
  }
  const base = path.basename(file);

  if (base.endsWith('.json')) {
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(text);
    } catch (error) {
      throw new Error(`setup-xmas: ${file} is not valid JSON: ${(error as Error).message}`);
    }
    const found = versionFromPackageJson(json);
    if (!found) {
      throw new Error(
        `setup-xmas: ${file} names no xmas version. Put one in devEngines.runtime ` +
          `({ "name": "xmas", "version": "..." }), engines.xmas, or packageManager ("xmas@...").`,
      );
    }
    return found;
  }

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter((line) => line !== '');

  if (base === '.tool-versions') {
    for (const line of lines) {
      const [tool, version] = line.split(/\s+/);
      if (tool === 'xmas' && version) return version;
    }
    throw new Error(`setup-xmas: ${file} has no "xmas <version>" line.`);
  }

  if (lines.length === 0) throw new Error(`setup-xmas: ${file} is empty.`);
  return lines[0];
}

function versionFromPackageJson(json: Record<string, unknown>): string | undefined {
  const devEngines = json.devEngines as Record<string, unknown> | undefined;
  const runtime = devEngines?.runtime;
  const runtimes = Array.isArray(runtime) ? runtime : runtime ? [runtime] : [];
  for (const entry of runtimes as Array<Record<string, unknown>>) {
    if (entry?.name === 'xmas' && typeof entry.version === 'string') return entry.version;
  }
  const engines = json.engines as Record<string, unknown> | undefined;
  if (typeof engines?.xmas === 'string') return engines.xmas;
  const pm = json.packageManager;
  if (typeof pm === 'string' && pm.startsWith('xmas@')) {
    return pm.slice('xmas@'.length).split('+')[0];
  }
  return undefined;
}
