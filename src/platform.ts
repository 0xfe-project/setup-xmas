/** The release targets Xmas.JS ships, keyed by `${process.platform}-${process.arch}`. */
const TARGETS: Record<string, string> = {
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
  'win32-x64': 'x86_64-pc-windows-msvc',
};

export interface Platform {
  /** The Rust target triple in the release asset names. */
  target: string;
  /** `linux`, `macos` or `windows`: the runner OS as it appears in cache keys. */
  os: string;
  /** `x64` or `arm64`. */
  arch: string;
  /** `.tar.gz`, or `.zip` on Windows. */
  archiveExt: string;
  /** `xmas`, or `xmas.exe` on Windows. */
  binaryName: string;
}

export function detectPlatform(
  platform: string = process.platform,
  arch: string = process.arch,
): Platform {
  const target = TARGETS[`${platform}-${arch}`];
  if (!target) {
    const supported = Object.keys(TARGETS).join(', ');
    throw new Error(
      `setup-xmas: Xmas.JS publishes no build for ${platform}/${arch}. ` +
        `Supported platforms (platform-arch): ${supported}. ` +
        `On GitHub-hosted runners that is ubuntu (x64 and arm64), macos (arm64 and x64) and windows (x64).`,
    );
  }
  const windows = platform === 'win32';
  return {
    target,
    os: windows ? 'windows' : platform === 'darwin' ? 'macos' : 'linux',
    arch,
    archiveExt: windows ? '.zip' : '.tar.gz',
    binaryName: windows ? 'xmas.exe' : 'xmas',
  };
}
