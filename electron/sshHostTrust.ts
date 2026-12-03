import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';

export function sshHostKeyType(key: Buffer): string | undefined {
  const length = key.length >= 4 ? key.readUInt32BE(0) : 0;
  if (length > 0 && length <= key.length - 4) return key.toString('ascii', 4, 4 + length);
}

export function sshHostFingerprint(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

export function createSSHHostTrust(filePath: string) {
  let lastWrite = Promise.resolve();

  const read = async (): Promise<Record<string, string>> => {
    let json: string;
    try {
      json = await readFile(filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }

    const stored = JSON.parse(json) as unknown;
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)
      || !Object.values(stored).every((entry) => typeof entry === 'string' && /^SHA256:[A-Za-z0-9+/]{43}$/.test(entry))) {
      throw new Error('El registro local de huellas SSH está dañado.');
    }
    return stored as Record<string, string>;
  };

  const endpoint = (host: string, port: number) => JSON.stringify([host.toLowerCase(), port]);

  return {
    async get(host: string, port: number): Promise<string | undefined> {
      await lastWrite;
      return (await read())[endpoint(host, port)];
    },

    save(host: string, port: number, previous: string | undefined, fingerprint: string): Promise<void> {
      const update = lastWrite.then(async () => {
        const trusted = await read();
        const address = endpoint(host, port);
        if (trusted[address] !== previous) {
          throw new Error('La huella guardada cambió. Reabrí la sesión para verificarla.');
        }
        trusted[address] = fingerprint;
        const temporary = `${filePath}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify(trusted), { mode: 0o600, flag: 'wx' });
          await rename(temporary, filePath);
        } finally {
          await rm(temporary, { force: true });
        }
      });
      lastWrite = update.catch(() => {});
      return update;
    }
  };
}

export type SSHHostTrust = ReturnType<typeof createSSHHostTrust>;
