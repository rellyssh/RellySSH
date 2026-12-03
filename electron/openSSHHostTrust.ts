import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { sshHostKeyType } from './sshHostTrust';

const execFileAsync = promisify(execFile);
export type OpenSSHHostKeyStatus = 'trusted' | 'revoked' | 'unknown';

const windows = process.platform === 'win32';
const sshKeygen = windows
  ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh-keygen.exe')
  : '/usr/bin/ssh-keygen';
const userKeyDirectory = path.join(os.homedir(), '.ssh');
const systemKeyDirectory = windows ? path.join(process.env.ProgramData || 'C:\\ProgramData', 'ssh') : '/etc/ssh';
const defaultFiles = [
  path.join(userKeyDirectory, 'known_hosts'),
  path.join(userKeyDirectory, 'known_hosts2'),
  path.join(systemKeyDirectory, 'ssh_known_hosts'),
  path.join(systemKeyDirectory, 'ssh_known_hosts2')
];

async function findEntries(host: string, file: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync(sshKeygen, ['-F', host, '-f', file], {
      timeout: 3000,
      maxBuffer: 256 * 1024,
      windowsHide: true
    });
    return stdout;
  } catch {
    // No match, missing OpenSSH or unreadable file cannot establish trust.
    return '';
  }
}

export async function checkOpenSSHHostKey(
  host: string, port: number, publicKey: Buffer, files: readonly string[] = defaultFiles
): Promise<OpenSSHHostKeyStatus> {
  const keyType = sshHostKeyType(publicKey);
  if (!keyType) return 'unknown';
  const address = host.toLowerCase();
  const lookup = port === 22 ? address : `[${address}]:${port}`;
  const matches = await Promise.all(files.map((file) => findEntries(lookup, file)));
  const encoded = publicKey.toString('base64');
  let trusted = false;

  for (const output of matches) {
    for (const line of output.split(/\r?\n/)) {
      const entry = line.trim();
      if (!entry || entry.startsWith('#')) continue;
      const parts = entry.split(/\s+/, 4);
      const marker = parts[0].startsWith('@') ? parts.shift() : undefined;
      const [, type, key] = parts;
      if (type !== keyType || key !== encoded) continue;
      if (marker === '@revoked') return 'revoked';
      if (!marker) trusted = true;
    }
  }

  return trusted ? 'trusted' : 'unknown';
}
