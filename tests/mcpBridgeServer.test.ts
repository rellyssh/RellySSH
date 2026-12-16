import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createMCPBridgeServer, type MCPBridgeSSH } from '../electron/mcpBridgeServer';
import type { VaultData } from '../src/types';

function createSampleVault(): VaultData {
  return {
    version: 2,
    updatedAt: '2026-12-16T00:00:00.000Z',
    keys: [
      {
        id: 'key-1',
        name: 'deploy-key',
        privateKey: 'PRIVATE-KEY-SECRET',
        passphrase: 'KEY-PASSPHRASE-SECRET',
        createdAt: '2026-12-16T00:00:00.000Z'
      }
    ],
    servers: [
      {
        id: 'srv-1',
        name: 'web-01',
        host: '10.0.0.1',
        port: 22,
        username: 'ubuntu',
        authType: 'password',
        password: 'SUPER-SECRET-PASSWORD',
        createdAt: '2026-12-16T00:00:00.000Z'
      },
      {
        id: 'srv-2',
        name: 'web-02',
        host: '10.0.0.2',
        port: 22,
        username: 'ubuntu',
        authType: 'key',
        keyId: 'key-1',
        createdAt: '2026-12-16T00:00:00.000Z'
      }
    ]
  };
}

function createMockSSH(): MCPBridgeSSH {
  return {
    connect: vi.fn(async (sessionId, server) => ({ success: true, keyExchange: 'curve25519-sha256' })),
    disconnect: vi.fn(),
    sendData: vi.fn(),
    listSessions: vi.fn(() => [
      { sessionId: 's1', serverId: 'srv-1', serverName: 'web-01', host: '10.0.0.1', port: 22, username: 'ubuntu', connected: true },
      { sessionId: 's2', serverId: 'srv-2', serverName: 'web-02', host: '10.0.0.2', port: 22, username: 'ubuntu', connected: true }
    ]),
    getSessionOutput: vi.fn((sessionId) => ({ found: true, output: `output:${sessionId}` })),
    exec: vi.fn(async (sessionId, command) => ({
      sessionId,
      serverId: sessionId === 's1' ? 'srv-1' : 'srv-2',
      serverName: sessionId === 's1' ? 'web-01' : 'web-02',
      host: sessionId === 's1' ? '10.0.0.1' : '10.0.0.2',
      success: true,
      exitCode: 0,
      stdout: `ok:${sessionId}:${command}`,
      stderr: '',
      durationMs: 5
    }))
  };
}

describe('MCPBridgeServer', () => {
  it('lista servidores sin filtrar secretos de la bóveda', async () => {
    const ssh = createMockSSH();
    const vault = createSampleVault();
    const bridge = createMCPBridgeServer({
      userDataDir: os.tmpdir(),
      bridgeScriptPath: '/app/mcpStdio.js',
      nodeExecutablePath: 'node',
      ssh,
      getVault: () => vault
    });

    const res = (await bridge._handleMethodForTest('list_servers')) as { servers: Record<string, unknown>[] };
    expect(res.servers).toHaveLength(2);
    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain('SUPER-SECRET-PASSWORD');
    expect(serialized).not.toContain('PRIVATE-KEY-SECRET');
    expect(serialized).not.toContain('KEY-PASSPHRASE-SECRET');
  });

  it('ejecuta comandos en modo broadcast sobre múltiples sesiones y respeta solo lectura', async () => {
    const ssh = createMockSSH();
    const vault = createSampleVault();
    const bridge = createMCPBridgeServer({
      userDataDir: os.tmpdir(),
      bridgeScriptPath: '/app/mcpStdio.js',
      nodeExecutablePath: 'node',
      ssh,
      getVault: () => vault
    });

    const broadcast = (await bridge._handleMethodForTest('exec_command', {
      sessionIds: ['s1', 's2'],
      command: 'uptime'
    })) as { broadcastCount: number; results: Array<{ sessionId: string; stdout: string }> };

    expect(broadcast.broadcastCount).toBe(2);
    expect(broadcast.results.map((r) => r.sessionId)).toEqual(['s1', 's2']);
    expect(ssh.exec).toHaveBeenCalledTimes(2);

    await bridge.updateConfig({ enabled: false, readOnly: true });
    await expect(
      bridge._handleMethodForTest('exec_command', { sessionIds: ['s1'], command: 'uptime' })
    ).rejects.toThrow('solo lectura');
  });

  it('filtra sesiones y comandos según allowedServerIds', async () => {
    const ssh = createMockSSH();
    const vault = createSampleVault();
    const bridge = createMCPBridgeServer({
      userDataDir: os.tmpdir(),
      bridgeScriptPath: '/app/mcpStdio.js',
      nodeExecutablePath: 'node',
      ssh,
      getVault: () => vault
    });

    await bridge.updateConfig({ enabled: false, allowedServerIds: ['srv-2'] });
    const listRes = (await bridge._handleMethodForTest('list_sessions')) as { sessions: Array<{ serverId: string }> };
    expect(listRes.sessions.map((s) => s.serverId)).toEqual(['srv-2']);

    await bridge._handleMethodForTest('send_terminal_input', {
      serverIds: ['srv-1', 'srv-2'],
      input: 'ls',
      appendNewline: true
    });
    expect(ssh.sendData).toHaveBeenCalledTimes(1);
    expect(ssh.sendData).toHaveBeenCalledWith('s2', 'ls\n');
  });

  it('autentica peticiones por socket local con token efímero', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rellyssh-mcp-test-'));
    const ssh = createMockSSH();
    const vault = createSampleVault();
    const bridge = createMCPBridgeServer({
      userDataDir: tempDir,
      bridgeScriptPath: '/app/mcpStdio.js',
      nodeExecutablePath: 'node',
      ssh,
      getVault: () => vault
    });

    try {
      const status = await bridge.updateConfig({ enabled: true });
      const connInfo = JSON.parse(await fs.readFile(status.connectionFilePath, 'utf8')) as {
        socketPath: string;
        token: string;
      };

      const sendRaw = (payload: Record<string, unknown>) =>
        new Promise<{ ok: boolean; error?: string; result?: unknown }>((resolve, reject) => {
          const client = net.createConnection(connInfo.socketPath);
          let buf = '';
          client.setEncoding('utf8');
          client.on('connect', () => client.write(`${JSON.stringify(payload)}\n`));
          client.on('data', (chunk) => {
            buf += chunk;
            const idx = buf.indexOf('\n');
            if (idx !== -1) {
              client.destroy();
              resolve(JSON.parse(buf.slice(0, idx)));
            }
          });
          client.on('error', reject);
        });

      const bad = await sendRaw({ id: '1', token: 'wrong-token', method: 'list_sessions' });
      expect(bad.ok).toBe(false);

      const good = await sendRaw({ id: '2', token: connInfo.token, method: 'list_sessions' });
      expect(good.ok).toBe(true);
    } finally {
      await bridge.stop();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
