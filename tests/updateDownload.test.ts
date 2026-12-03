import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadVerifiedAsset } from '../electron/updateDownload';

const file = 'Terminal.RellySSH-1.3.2.AppImage';
const url = `https://github.com/rellyssh/RellySSH/releases/download/v1.3.2/${file}`;
const expected = createHash('sha256').update('verified package').digest('hex');

describe('verified installer downloads', () => {
  let directory: string;
  beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'rellyssh-update-')); });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  it('requires a valid hash and an official installer URL before fetching', async () => {
    const fetcher = vi.fn();
    await expect(downloadVerifiedAsset(directory, url, file, undefined, fetcher)).rejects.toThrow('SHA-256');
    await expect(downloadVerifiedAsset(directory, url, '../' + file, expected, fetcher)).rejects.toThrow('oficial');
    await expect(downloadVerifiedAsset(directory, url.replace('github.com', 'other.example'), file, expected, fetcher)).rejects.toThrow('oficial');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not follow a redirect outside the GitHub asset service', async () => {
    const fetcher = vi.fn(async () => Response.redirect('https://other.example/download'));
    await expect(downloadVerifiedAsset(directory, url, file, expected, fetcher)).rejects.toThrow('origen no autorizado');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('discards a mismatching download and retains an existing installer', async () => {
    const fetcher = vi.fn(async () => new Response('different package'));
    await expect(downloadVerifiedAsset(directory, url, file, expected, fetcher)).rejects.toThrow('no coincide');
    expect(await readdir(directory)).toEqual([]);
    await writeFile(path.join(directory, file), 'existing installer');
    fetcher.mockImplementation(async () => new Response('verified package'));
    await expect(downloadVerifiedAsset(directory, url, file, expected, fetcher)).rejects.toThrow('Ya existe');
    expect(await readdir(directory)).toEqual([file]);
    expect(await readFile(path.join(directory, file), 'utf8')).toBe('existing installer');
  });

  it('publishes a verified installer from an allowed redirect', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.redirect('https://release-assets.githubusercontent.com/download'))
      .mockResolvedValueOnce(new Response('verified package'));
    await expect(downloadVerifiedAsset(directory, url, file, expected, fetcher)).resolves.toMatchObject({
      matches: true, actualHash: expected, filePath: path.join(directory, file)
    });
    expect(await readdir(directory)).toEqual([file]);
    expect(await readFile(path.join(directory, file), 'utf8')).toBe('verified package');
  });
});
