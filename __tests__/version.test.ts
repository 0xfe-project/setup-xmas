import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assetStem, binaryCacheKey, checkVariant, parseSums, parseVariant, toolName } from '../src/install.js';
import { detectPlatform } from '../src/platform.js';
import { storeDirs } from '../src/deps.js';
import { parseVersionRequest, pickVersion, readVersionFile, releaseVersions } from '../src/version.js';

const rel = (tag_name: string, prerelease = tag_name.includes('-'), draft = false) => ({ tag_name, prerelease, draft });

describe('parseVersionRequest', () => {
  it('understands keywords, exact versions and ranges', () => {
    expect(parseVersionRequest('latest')).toEqual({ kind: 'latest' });
    expect(parseVersionRequest('')).toEqual({ kind: 'latest' });
    expect(parseVersionRequest('rc')).toEqual({ kind: 'rc' });
    expect(parseVersionRequest('v0.10.0-rc.3')).toEqual({ kind: 'exact', version: '0.10.0-rc.3' });
    expect(parseVersionRequest('0.10.0-rc.3')).toEqual({ kind: 'exact', version: '0.10.0-rc.3' });
    expect(parseVersionRequest('^0.10.0')).toEqual({ kind: 'range', range: '^0.10.0' });
    expect(() => parseVersionRequest('banana')).toThrow(/not a version/);
  });
});

describe('pickVersion', () => {
  const onlyRcs = releaseVersions([rel('v0.10.0-rc.1'), rel('v0.10.0-rc.3'), rel('v0.10.0-rc.2'), rel('nightly')]);
  const withStable = releaseVersions([rel('v0.11.0-rc.1'), rel('v0.10.0'), rel('v0.10.0-rc.3'), rel('v0.12.0', false, true)]);

  it('latest falls back to pre-releases while there is no stable release', () => {
    expect(pickVersion({ kind: 'latest' }, onlyRcs)).toBe('0.10.0-rc.3');
    expect(pickVersion({ kind: 'latest' }, withStable)).toBe('0.10.0');
  });
  it('rc is the newest release of any kind; drafts never count', () => {
    expect(pickVersion({ kind: 'rc' }, withStable)).toBe('0.11.0-rc.1');
  });
  it('exact', () => {
    expect(pickVersion({ kind: 'exact', version: '0.10.0-rc.2' }, onlyRcs)).toBe('0.10.0-rc.2');
    expect(pickVersion({ kind: 'exact', version: '0.9.0' }, onlyRcs)).toBeUndefined();
  });
  it('ranges prefer stable, then accept pre-releases', () => {
    expect(pickVersion({ kind: 'range', range: '0.10.x' }, withStable)).toBe('0.10.0');
    expect(pickVersion({ kind: 'range', range: '^0.10.0-rc.1' }, onlyRcs)).toBe('0.10.0-rc.3');
    expect(pickVersion({ kind: 'range', range: '^0.10' }, onlyRcs)).toBe('0.10.0-rc.3');
    expect(pickVersion({ kind: 'range', range: '>=1' }, onlyRcs)).toBeUndefined();
  });
});

describe('readVersionFile', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-xmas-'));
  const write = (name: string, text: string) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text);
    return file;
  };

  it('.xmas-version', () => {
    expect(readVersionFile(write('.xmas-version', '# pinned\nv0.10.0-rc.3\n'))).toBe('v0.10.0-rc.3');
  });
  it('.tool-versions', () => {
    expect(readVersionFile(write('.tool-versions', 'nodejs 24.1.0\nxmas 0.10.0-rc.2\n'))).toBe('0.10.0-rc.2');
  });
  it('package.json, in order of preference', () => {
    const pkg = (json: object) => readVersionFile(write('package.json', JSON.stringify(json)));
    expect(pkg({ devEngines: { runtime: { name: 'xmas', version: '^0.10' } }, engines: { xmas: '1' } })).toBe('^0.10');
    expect(pkg({ devEngines: { runtime: [{ name: 'node', version: '24' }, { name: 'xmas', version: 'rc' }] } })).toBe('rc');
    expect(pkg({ engines: { xmas: '0.10.0-rc.3' } })).toBe('0.10.0-rc.3');
    expect(pkg({ packageManager: 'xmas@0.10.0-rc.1+sha256.abc' })).toBe('0.10.0-rc.1');
    expect(() => pkg({ packageManager: 'pnpm@10' })).toThrow(/names no xmas version/);
  });
});

describe('detectPlatform', () => {
  it('maps every shipped target', () => {
    expect(detectPlatform('linux', 'x64').target).toBe('x86_64-unknown-linux-gnu');
    expect(detectPlatform('linux', 'arm64').target).toBe('aarch64-unknown-linux-gnu');
    expect(detectPlatform('darwin', 'arm64').target).toBe('aarch64-apple-darwin');
    expect(detectPlatform('darwin', 'x64').os).toBe('macos');
    const win = detectPlatform('win32', 'x64');
    expect([win.target, win.archiveExt, win.binaryName]).toEqual(['x86_64-pc-windows-msvc', '.zip', 'xmas.exe']);
  });
  it('rejects the rest clearly', () => {
    expect(() => detectPlatform('win32', 'arm64')).toThrow(/no build for win32\/arm64/);
    expect(() => detectPlatform('freebsd', 'x64')).toThrow(/Supported platforms/);
  });
});

describe('helpers', () => {
  it('parseSums', () => {
    const sums = parseSums(`${'a'.repeat(64)}  xmas-v1-x.tar.gz\n${'B'.repeat(64)} *xmas-v1-y.zip\r\n`);
    expect(sums.get('xmas-v1-x.tar.gz')).toBe('a'.repeat(64));
    expect(sums.get('xmas-v1-y.zip')).toBe('b'.repeat(64));
  });
  it('storeDirs puts one store beside each lockfile', () => {
    const p = path.join;
    expect(storeDirs([p('/w', 'a', 'xmas.lock'), p('/w', 'xmas.lock'), p('/w', 'a', 'xmas.lock')])).toEqual(
      [p('/w', '.xmas', 'store'), p('/w', 'a', '.xmas', 'store')].sort(),
    );
  });
});

describe('variant', () => {
  it('accepts the known builds and nothing else', () => {
    expect(parseVariant('')).toBe('default');
    expect(parseVariant('default')).toBe('default');
    expect(parseVariant(' LIBC ')).toBe('libc');
    expect(parseVariant('standalone')).toBe('standalone');
    expect(parseVariant('full-embed')).toBe('full-embed');
    expect(parseVariant('Small_Embed')).toBe('small-embed');
    expect(() => parseVariant('musl')).toThrow(/"small-embed", not "musl"/);
  });

  it('refuses the three builds on releases from before rc.17', () => {
    for (const v of ['standalone', 'full-embed', 'small-embed'] as const) {
      expect(() => checkVariant('0.10.0-rc.16', v)).toThrow(/predates the/);
      expect(() => checkVariant('0.10.0-rc.17', v)).not.toThrow();
      expect(() => checkVariant('0.10.0', v)).not.toThrow();
    }
    expect(() => checkVariant('0.10.0-rc.3', 'default')).not.toThrow();
    expect(() => checkVariant('0.10.0-rc.5', 'libc')).not.toThrow();
  });

  it('names the release asset, the tool and the cache key per build', () => {
    expect(assetStem('v0.11.0', 'x86_64-unknown-linux-gnu', 'default')).toBe('xmas-v0.11.0-x86_64-unknown-linux-gnu');
    expect(assetStem('v0.11.0', 'x86_64-pc-windows-msvc', 'libc')).toBe('xmas-libc-v0.11.0-x86_64-pc-windows-msvc');
    expect(toolName('default')).toBe('xmas');
    expect(toolName('libc')).toBe('xmas-libc');
    const linux = detectPlatform('linux', 'x64');
    expect(binaryCacheKey('0.11.0', linux)).toBe('setup-xmas-bin-v1-0.11.0-x86_64-unknown-linux-gnu');
    expect(binaryCacheKey('0.11.0', linux, 'libc')).toBe('setup-xmas-bin-v1-libc-0.11.0-x86_64-unknown-linux-gnu');
    expect(assetStem('v0.11.0', 'aarch64-apple-darwin', 'standalone')).toBe('xmas-v0.11.0-aarch64-apple-darwin');
    expect(assetStem('v0.11.0', 'aarch64-apple-darwin', 'full-embed')).toBe('xmas-full-embed-v0.11.0-aarch64-apple-darwin');
    expect(assetStem('v0.11.0', 'aarch64-apple-darwin', 'small-embed')).toBe('xmas-small-embed-v0.11.0-aarch64-apple-darwin');
    expect(toolName('standalone')).toBe('xmas');
    expect(toolName('full-embed')).toBe('xmas-full-embed');
    expect(toolName('small-embed')).toBe('xmas-small-embed');
    expect(binaryCacheKey('0.11.0', linux, 'standalone')).toBe(binaryCacheKey('0.11.0', linux));
    expect(binaryCacheKey('0.11.0', linux, 'small-embed')).toBe('setup-xmas-bin-v1-small-embed-0.11.0-x86_64-unknown-linux-gnu');
  });
});
