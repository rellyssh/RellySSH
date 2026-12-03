import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Server, type Connection } from 'ssh2';
import { describe, expect, it, vi } from 'vitest';
import { setupSSHHandlers } from '../electron/ssh';
import { createSSHHostTrust, sshHostFingerprint } from '../electron/sshHostTrust';
import type { SSHServer } from '../src/types';

describe('SSH host trust', () => {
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
    const ssh = setupSSHHandlers(window, trust);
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
      const first = await ssh.connect('test', config);
      expect(first.success).toBe(false);
      expect(first.hostKey?.presented).toMatch(/^SHA256:/);
      expect(authenticate).not.toHaveBeenCalled();
      const presented = first.hostKey!.presented;
      const wrong = sshHostFingerprint(Buffer.from('another key'));
      await expect(ssh.verifyHostKey('test', wrong)).resolves.toMatchObject({ success: false });
      await expect(ssh.verifyHostKey('test', presented)).resolves.toEqual({ success: true });
      await expect(ssh.connect('test', config)).resolves.toMatchObject({ success: true, keyExchange: expect.any(String) });
      expect(authenticate).toHaveBeenCalled();
      ssh.disconnect('test');

      authenticate.mockClear();
      await trust.save(config.host, port, presented, wrong);
      await expect(ssh.connect('test', config)).resolves.toMatchObject({
        success: false, hostKey: { previous: wrong, presented }
      });
      expect(authenticate).not.toHaveBeenCalled();
    } finally {
      ssh.disconnect('test');
      for (const client of connections) client.end();
      await new Promise<void>((resolve) => server.close(resolve));
      await rm(directory, { recursive: true, force: true });
    }
  });
});
