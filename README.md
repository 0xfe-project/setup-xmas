# setup-xmas

Install [Xmas.JS](https://github.com/0xfe-project/Xmas.JS) — the `xmas` binary — in GitHub Actions,
put it on `PATH`, and cache both the binary and the package store that `xmas install` fills.

```yaml
- uses: actions/checkout@v7
- uses: 0xfe-project/setup-xmas@v1
- run: xmas install --immutable
- run: xmas test
```

Every release archive is checked against the release's `SHA256SUMS` before it is unpacked; a
mismatch, or an archive missing from `SHA256SUMS`, fails the step.

## Usage

```yaml
name: CI
on: [push, pull_request]

jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-latest, ubuntu-24.04-arm, macos-latest, windows-latest]
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@v7

      - uses: 0xfe-project/setup-xmas@v1
        id: xmas
        with:
          xmas-version: latest        # or rc, 0.10.0-rc.3, v0.10.0-rc.3, ^0.10 ...

      - run: xmas install --immutable
      - run: xmas test
      - run: echo "xmas ${{ steps.xmas.outputs.xmas-version }}, deps cache hit ${{ steps.xmas.outputs.cache-hit }}"
```

Pin a version from a file in the repository:

```yaml
- uses: 0xfe-project/setup-xmas@v1
  with:
    xmas-version-file: .xmas-version
```

Pick a build of xmas. From v0.10.0-rc.17 every release has three:

| `variant` | Asset | What it is |
|---|---|---|
| `standalone` | `xmas-<tag>-<target>` | For development, like bun: everything, the bundler (`xmas bundle`) and `xmas:ffi` included |
| `full-embed` | `xmas-full-embed-<tag>-<target>` | What a packed single executable runs on: all of the runtime (`xmas:ffi`, `xmas:sqlite`, `xmas:image`), none of the tools |
| `small-embed` | `xmas-small-embed-<tag>-<target>` | The smallest runtime: no FFI, no bundler, no `xmas:sqlite`, no `xmas:image` |
| `default` | `xmas-<tag>-<target>` | The plain asset of any release: the standalone build from rc.17 on |
| `libc` | `xmas-libc-<tag>-<target>` | The build with `xmas:ffi` (from rc.5); from rc.17 on the same binary as `full-embed` |

```yaml
- uses: 0xfe-project/setup-xmas@v1
  with:
    xmas-version: rc
    variant: full-embed
```

Asking for `standalone`, `full-embed` or `small-embed` from a release before v0.10.0-rc.17, or
`libc` from one before v0.10.0-rc.5, fails with a message that says so.

A monorepo with several projects, each with its own lockfile:

```yaml
- uses: 0xfe-project/setup-xmas@v1
  with:
    cache-dependency-path: |
      apps/*/xmas.lock
      packages/*/xmas.lock
```

## Inputs

| Input | Default | |
|---|---|---|
| `xmas-version` | `latest` | Which `xmas` to install, see [Versions](#versions). |
| `xmas-version-file` | | Read the version from a file instead, see [Version files](#version-files). Takes precedence over `xmas-version`. |
| `variant` | `default` | Which build to install: `standalone`, `full-embed`, `small-embed` (releases from v0.10.0-rc.17 on), `default` (the `xmas-<tag>-<target>` asset of any release) or `libc` (the `xmas-libc-<tag>-<target>` asset, from rc.5 on). See the table above. |
| `cache` | `true` | Cache the package store (`.xmas/store`). |
| `cache-dependency-path` | `**/xmas.lock` | Glob(s), one per line, of the lockfiles to key the dependency cache on. The store beside each matched lockfile is cached. `node_modules` and `.xmas` are never searched. |
| `token` | `${{ github.token }}` | Used to list Xmas.JS releases through the GitHub API, so the anonymous rate limit (60 requests an hour per IP) never applies. Not sent with downloads. |

### Versions

| `xmas-version` | Installs |
|---|---|
| `latest` | The newest stable release. While Xmas.JS has published no stable release yet, the newest pre-release. |
| `rc` | The newest release of any kind, pre-releases included (also accepted: `prerelease`, `next`). |
| `0.10.0-rc.3`, `v0.10.0-rc.3` | Exactly that release. Needs no API call. |
| `^0.10`, `0.10.x`, `>=0.10.0-rc.2` | The highest release in the range; stable releases are preferred, and pre-releases are considered when no stable release satisfies it. |

### Version files

| File | What is read |
|---|---|
| `.xmas-version` (or any other name) | The first line that is not empty or a `#` comment, e.g. `0.10.0-rc.3`. |
| `.tool-versions` | The `xmas <version>` line (asdf / mise format). |
| `package.json` (any `*.json`) | In order: `devEngines.runtime` — an object, or an entry of an array, with `"name": "xmas"` and a `version`; then `engines.xmas`; then `packageManager` when it is `xmas@<version>`. |

Whatever is read accepts the same values as `xmas-version` (`latest`, `rc`, exact, range). The path
is relative to the workspace, so check out the repository first.

```json
{
  "devEngines": { "runtime": { "name": "xmas", "version": "^0.10" } }
}
```

## Outputs

| Output | |
|---|---|
| `xmas-version` | The version installed, without the `v`, e.g. `0.10.0-rc.3`. |
| `xmas-path` | Full path of the `xmas` (`xmas.exe` on Windows) executable. |
| `cache-hit` | `true` when the dependency cache was restored from its exact key, `false` otherwise (no cache, a prefix match, or `cache: false`). |
| `binary-cache-hit` | `true` when the binary came from a cache instead of a download. |
| `binary-source` | `tool-cache`, `actions-cache` or `download`. |
| `variant` | The build installed, as asked for: `default`, `libc`, `standalone`, `full-embed` or `small-embed`. |

## Caching

There are two caches, both on by default.

### The binary

1. **The runner's tool cache** (`@actions/tool-cache`):
   `$RUNNER_TOOL_CACHE/xmas/<version>/<arch>/xmas`. Using the action twice in a job, or on a
   self-hosted runner that keeps its tool cache, does not download again.
2. **The actions cache** (`@actions/cache`), shared by every runner of the repository, keyed
   `setup-xmas-bin-v1-<version>-<target>`, e.g.
   `setup-xmas-bin-v1-0.10.0-rc.3-aarch64-apple-darwin`. It holds the already verified binary
   (from `$RUNNER_TEMP/setup-xmas/xmas-<version>-<target>/`) and is saved as soon as a download
   finishes, so the other jobs of the same run can already use it.
3. Otherwise the release archive is downloaded from
   `https://github.com/0xfe-project/Xmas.JS/releases/download/v<version>/xmas-v<version>-<target>.tar.gz`
   (`.zip` on Windows) and checked against `SHA256SUMS`.

With another `variant` every name above gets the build's: for `full-embed` the tool is
`xmas-full-embed` (`$RUNNER_TOOL_CACHE/xmas-full-embed/<version>/<arch>/xmas`), the cache key is
`setup-xmas-bin-v1-full-embed-<version>-<target>`, and the archive is
`xmas-full-embed-v<version>-<target>.tar.gz`; `libc` and `small-embed` likewise. `standalone` is the
same asset as `default` and shares its names. The binary inside is always called `xmas`, and from
rc.17 on `xmas --version` ends in the build's name: `(standalone)`, `(full-embed)` or `(small-embed)`.

### Dependencies

`xmas install` keeps downloaded packages in **`.xmas/store` inside the project directory** — the
directory holding `package.json` and `xmas.lock`, where `xmas install` runs — and links
`node_modules` from it. It is not under the home directory, and no environment variable moves it.
So the action caches, for every lockfile `cache-dependency-path` matches, the `.xmas/store` beside
it:

| | |
|---|---|
| Paths | `<dir of each xmas.lock>/.xmas/store` |
| Key | `xmas-store-<os>-<arch>-<hash of the matched lockfiles>`, e.g. `xmas-store-linux-x64-3f2a…` (`os` is `linux`, `macos` or `windows`) |
| Restore keys | `xmas-store-<os>-<arch>-` — the most recent store of the same platform, when the lockfile changed |
| Saved | In the post step at the end of the job, only if the job succeeded and the exact key was not hit. |

`node_modules` is not cached: with the store in place `xmas install` only links, which takes
milliseconds. Use `xmas install --immutable` in CI so the lockfile is what the cache was keyed on.

Run the action **after** `actions/checkout`, or there is no lockfile to key the cache on (the
action warns and skips the dependency cache).

## Platforms

| Runner | Target |
|---|---|
| `ubuntu-*` (x64) | `x86_64-unknown-linux-gnu` |
| `ubuntu-*-arm` (arm64) | `aarch64-unknown-linux-gnu` |
| `macos-*` (arm64) | `aarch64-apple-darwin` |
| `macos-*-intel` (x64) | `x86_64-apple-darwin` |
| `windows-*` (x64) | `x86_64-pc-windows-msvc` |

Anything else (Windows on arm64, musl Linux, ...) fails with a message listing what is supported.

## Development

```sh
npm ci
npm test          # unit tests (vitest)
npm run build     # tsc + ncc into dist/ -- commit dist/, CI checks it is current
```

Releases: tag `vX.Y.Z`, and move the major tag (`v1`) to it.

## License

MIT
