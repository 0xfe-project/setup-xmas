import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cache from '@actions/cache';
import * as core from '@actions/core';
import * as glob from '@actions/glob';
import { type Platform } from './platform.js';

/** Lockfiles inside these directories belong to installed packages, not to the project. */
const EXCLUDE = ['!**/node_modules/**', '!**/.xmas/**'];

export const STATE = {
  enabled: 'deps-enabled',
  paths: 'deps-paths',
  primaryKey: 'deps-primary-key',
  matchedKey: 'deps-matched-key',
};

export function storePrefix(platform: Platform): string {
  return `xmas-store-${platform.os}-${platform.arch}-`;
}

/**
 * `xmas install` keeps its package store in `.xmas/store` under the directory it runs in -- the
 * one holding package.json and xmas.lock -- so each lockfile's directory has a store of its own.
 */
export function storeDirs(lockfiles: string[]): string[] {
  return [...new Set(lockfiles.map((file) => path.join(path.dirname(file), '.xmas', 'store')))].sort();
}

/** Restore the package stores. Returns whether the exact key was hit. */
export async function restoreDeps(dependencyPath: string, platform: Platform): Promise<boolean> {
  if (!cache.isFeatureAvailable()) {
    core.warning('setup-xmas: the actions cache is not available here; the dependency cache is off.');
    return false;
  }

  const patterns = [...dependencyPath.split(/\r?\n/).map((p) => p.trim()).filter(Boolean), ...EXCLUDE].join('\n');
  const globber = await glob.create(patterns, { matchDirectories: false });
  const lockfiles = (await globber.glob()).sort();
  if (lockfiles.length === 0) {
    core.warning(
      `setup-xmas: no lockfile matches cache-dependency-path (${dependencyPath.trim()}); the dependency ` +
        `cache is off. Check out the repository before this step, or set cache: false.`,
    );
    return false;
  }

  const hash = await glob.hashFiles(patterns);
  const prefix = storePrefix(platform);
  const primaryKey = `${prefix}${hash}`;
  const paths = storeDirs(lockfiles);
  core.info(`Lockfiles: ${lockfiles.join(', ')}`);
  core.info(`Store directories: ${paths.join(', ')}`);

  core.saveState(STATE.enabled, 'true');
  core.saveState(STATE.paths, JSON.stringify(paths));
  core.saveState(STATE.primaryKey, primaryKey);

  const matchedKey = await cache.restoreCache([...paths], primaryKey, [prefix]);
  if (matchedKey) core.saveState(STATE.matchedKey, matchedKey);

  if (!matchedKey) {
    core.info(`No dependency cache for ${primaryKey}`);
    return false;
  }
  if (matchedKey === primaryKey) {
    core.info(`Dependency cache restored from ${matchedKey}`);
    return true;
  }
  core.info(`Dependency cache restored from ${matchedKey} (a prefix match; ${primaryKey} is saved at the end of the job)`);
  return false;
}

/** The post step: save the stores unless they were restored from the exact key. */
export async function saveDeps(): Promise<void> {
  if (core.getState(STATE.enabled) !== 'true') return;
  const primaryKey = core.getState(STATE.primaryKey);
  const matchedKey = core.getState(STATE.matchedKey);
  if (primaryKey === matchedKey) {
    core.info(`Dependency cache hit on ${primaryKey}; not saving it again.`);
    return;
  }
  // Save under exactly the paths restore asked for: the cache version is a hash of that list.
  const paths = JSON.parse(core.getState(STATE.paths) || '[]') as string[];
  if (!paths.some((dir) => fs.existsSync(dir))) {
    core.info('No .xmas/store directory was created (did xmas install run?); nothing to save.');
    return;
  }
  try {
    await cache.saveCache(paths, primaryKey);
    core.info(`Dependency cache saved as ${primaryKey}`);
  } catch (error) {
    core.warning(`setup-xmas: saving the dependency cache failed: ${(error as Error).message}`);
  }
}
