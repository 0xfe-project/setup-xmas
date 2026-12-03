import { HttpClient } from '@actions/http-client';
import { type Release } from './version.js';

export const OWNER = '0xfe-project';
export const REPO = 'Xmas.JS';

/** Every release of Xmas.JS, newest first as the API orders them. */
export async function listReleases(token: string): Promise<Release[]> {
  const client = new HttpClient('setup-xmas');
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
  };
  if (token) headers.authorization = `Bearer ${token}`;

  const releases: Release[] = [];
  for (let page = 1; page <= 10; page++) {
    const url = `https://api.github.com/repos/${OWNER}/${REPO}/releases?per_page=100&page=${page}`;
    const response = await client.getJson<Release[]>(url, headers);
    if (response.statusCode !== 200 || !response.result) {
      throw new Error(`setup-xmas: listing releases of ${OWNER}/${REPO} failed (HTTP ${response.statusCode}).`);
    }
    releases.push(...response.result);
    if (response.result.length < 100) break;
  }
  return releases;
}

export function assetUrl(tag: string, asset: string): string {
  return `https://github.com/${OWNER}/${REPO}/releases/download/${tag}/${asset}`;
}
