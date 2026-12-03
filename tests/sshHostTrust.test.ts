import { createHmac, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Server, utils, type Connection } from 'ssh2';
import { describe, expect, it, vi } from 'vitest';
import { setupSSHHandlers } from '../electron/ssh';
import { createSSHHostTrust, sshHostFingerprint } from '../electron/sshHostTrust';
import { checkOpenSSHHostKey, type OpenSSHHostKeyStatus } from '../electron/openSSHHostTrust';
import type { SSHServer } from '../src/types';

describe('SSH host trust', () => {
  it.runIf(process.platform !== 'win32')('uses the OpenSSH lookup for hashed entries, ports and revoked keys', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'rellyssh-known-hosts-'));
    try {
      const file = path.join(directory, 'known_hosts');
      const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const parsed = utils.parseKey(privateKey.export({ format: 'pem', type: 'pkcs1' }));
      if (parsed instanceof Error) throw parsed;
      const key = parsed.getPublicSSH();
      const entry = `${parsed.type} ${key.toString('base64')}`;
      const salt = Buffer.alloc(20, 1);
      const hash = createHmac('sha1', salt).update('[example.test]:2222').digest('base64');
      await writeFile(file, `|1|${salt.toString('base64')}|${hash} ${entry}\n@cert-authority example.test ${entry}\n`);
      await expect(checkOpenSSHHostKey('EXAMPLE.TEST', 2222, key, [file])).resolves.toBe('trusted');
      await expect(checkOpenSSHHostKey('example.test', 22, key, [file])).resolves.toBe('changed');
      await expect(checkOpenSSHHostKey('example.test', 2200, key, [file])).resolves.toBe('unknown');
      await expect(checkOpenSSHHostKey('example.test', 22, key, [directory])).resolves.toBe('unavailable');

      const systemFile = path.join(directory, 'ssh_known_hosts');
      await writeFile(systemFile, `@revoked [example.test]:2222 ${entry}\n`);
      await expect(checkOpenSSHHostKey('example.test', 2222, key, [file, systemFile])).resolves.toBe('revoked');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps pins by hostname and port and refuses stale replacements', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'rellyssh-trust-'));
    try {
      const file = path.join(directory, 'trust.json');
      const trust = createSSHHostTrust(file);
      const first = sshHostFingerprint(Buffer.from('first key'));
      const second = sshHostFingerprint(Buffer.from('second key'));
      await expect(trust.get('example.test', 22)).resolves.toBeUndefined();
      await trust.save('Example.Test', 22, undefined, first);
      await expect(createSSHHostTrust(file).get('example.test', 22)).resolves.toBe(first);
      await expect(trust.get('example.test', 2222)).resolves.toBeUndefined();
      await expect(trust.save('example.test', 22, undefined, second)).rejects.toThrow('cambió');
      await trust.save('example.test', 22, first, second);
      await expect(trust.get('example.test', 22)).resolves.toBe(second);
      await writeFile(file, '{"invalid": false}');
      await expect(trust.get('example.test', 22)).rejects.toThrow('dañado');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('verifies the expected key before sending authentication to a loopback SSH server', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'rellyssh-ssh-'));
    const connections = new Set<Connection>();
    const authenticate = vi.fn();
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const server = new Server({ hostKeys: [privateKey.export({ format: 'pem', type: 'pkcs1' })] }, (client) => {
      connections.add(client);
      client.on('error', () => {});
      client.on('close', () => connections.delete(client));
      client.on('authentication', (request) => {
        authenticate();
        if (request.method === 'password' && request.password === 'fixture') request.accept();
        else request.reject(['password']);
      });
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (acceptPty) => acceptPty());
        session.on('shell', (acceptShell) => acceptShell());
      });
    });

    const window = { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as Electron.BrowserWindow;
    const trust = createSSHHostTrust(path.join(directory, 'trust.json'));
    let knownHost: OpenSSHHostKeyStatus = 'unknown';
    const ssh = setupSSHHandlers(window, trust, async () => knownHost);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const port = (server.address() as { port: number }).port;
      const config: SSHServer = {
        id: 'local', name: 'Local fixture', host: '127.0.0.1', port,
        username: 'fixture', authType: 'password', password: 'fixture', createdAt: ''
      };
      knownHost = 'trusted';
      await expect(ssh.connect('test', config)).resolves.toMatchObject({ success: true });
      await expect(trust.get(config.host, port)).resolves.toBeUndefined();
      ssh.disconnect('test');
      authenticate.mockClear();
      knownHost = 'changed';
      await expect(ssh.connect('test', config)).resolves.toMatchObject({
        success: false, hostKey: { changed: true, canTrustOnFirstUse: false }
      });
      await expect(ssh.verifyHostKey('test', { firstUse: true })).resolves.toMatchObject({ success: false });
      knownHost = 'unknown';
      const first = await ssh.connect('test', config);
      expect(first.success).toBe(false);
      expect(first.hostKey?.presented).toMatch(/^SHA256:/);
      expect(first.hostKey?.keyType).toBe('ssh-rsa');
      expect(first.hostKey?.canTrustOnFirstUse).toBe(true);
      expect(authenticate).not.toHaveBeenCalled();
      const presented = first.hostKey!.presented;
      const wrong = sshHostFingerprint(Buffer.from('another key'));
      await expect(ssh.verifyHostKey('test', { fingerprint: wrong })).resolves.toMatchObject({ success: false });
      knownHost = 'changed';
      await expect(ssh.verifyHostKey('test', { firstUse: true })).resolves.toMatchObject({ success: false });
      expect(authenticate).not.toHaveBeenCalled();
      knownHost = 'unknown';
      await expect(ssh.verifyHostKey('test', { firstUse: true })).resolves.toEqual({ success: true });
      await expect(trust.get(config.host, port)).resolves.toBe(presented);
      await expect(ssh.connect('test', config)).resolves.toMatchObject({ success: true, keyExchange: expect.any(String) });
      expect(authenticate).toHaveBeenCalled();
      ssh.disconnect('test');

      authenticate.mockClear();
      await trust.save(config.host, port, presented, wrong);
      knownHost = 'trusted';
      await expect(ssh.connect('test', config)).resolves.toMatchObject({
        success: false, hostKey: { previous: wrong, presented, changed: true, canTrustOnFirstUse: false }
      });
      await expect(ssh.verifyHostKey('test', { firstUse: true })).resolves.toMatchObject({ success: false });
      expect(authenticate).not.toHaveBeenCalled();

      await expect(ssh.verifyHostKey('test', { fingerprint: presented })).resolves.toEqual({ success: true });
      await expect(trust.get(config.host, port)).resolves.toBe(presented);
      knownHost = 'revoked';
      const revoked = await ssh.connect('test', config);
      expect(revoked).toMatchObject({ success: false, error: expect.stringContaining('revocada') });
      expect(revoked.hostKey).toBeUndefined();
      expect(authenticate).not.toHaveBeenCalled();
    } finally {
      ssh.disconnect('test');
      for (const client of connections) client.end();
      await new Promise<void>((resolve) => server.close(resolve));
      await rm(directory, { recursive: true, force: true });
    }
  });
});
