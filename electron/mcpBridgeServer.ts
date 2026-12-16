import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  MCPAuditEvent,
  MCPConfig,
  MCPStatus,
  SSHConnectResult,
  SSHExecResult,
  SSHKey,
  SSHServer,
  SSHSessionSummary,
  VaultData
} from '../src/types';

export interface MCPBridgeSSH {
  connect(sessionId: string, server: SSHServer, key?: SSHKey, cols?: number, rows?: number): Promise<SSHConnectResult>;
  disconnect(sessionId: string): void;
  sendData(sessionId: string, data: string): void;
  listSessions(): SSHSessionSummary[];
  getSessionOutput(sessionId: string, maxChars?: number): { found: boolean; output: string };
  exec(sessionId: string, command: string, timeoutMs?: number): Promise<SSHExecResult>;
}

export interface MCPBridgeDeps {
  userDataDir: string;
  bridgeScriptPath: string;
  nodeExecutablePath: string;
  ssh: MCPBridgeSSH;
  getVault: () => VaultData | null;
  onStatusChange?: (status: MCPStatus) => void;
}

interface BridgeRequest {
  id: string;
  token: string;
  method: string;
  params?: Record<string, unknown>;
}

interface BridgeResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

const MAX_AUDIT_EVENTS = 50;

export function createMCPBridgeServer(deps: MCPBridgeDeps) {
  const socketPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\rellyssh-mcp-${process.pid}`
    : path.join(deps.userDataDir, 'mcp-bridge.sock');
  const connectionFilePath = path.join(deps.userDataDir, 'mcp-connection.json');

  let config: MCPConfig = {
    enabled: false,
    readOnly: false,
    allowedServerIds: []
  };
  let authToken: string | null = null;
  let server: net.Server | null = null;
  let recentEvents: MCPAuditEvent[] = [];

  const pushAudit = (tool: string, target: string, status: MCPAuditEvent['status'], detail?: string) => {
    const event: MCPAuditEvent = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      tool,
      target,
      status,
      detail
    };
    recentEvents = [event, ...recentEvents].slice(0, MAX_AUDIT_EVENTS);
    deps.onStatusChange?.(getStatus());
  };

  const getStatus = (): MCPStatus => ({
    ...config,
    socketPath,
    connectionFilePath,
    bridgeScriptPath: deps.bridgeScriptPath,
    nodeExecutablePath: deps.nodeExecutablePath,
    vaultUnlocked: deps.getVault() !== null,
    activeSessionsCount: deps.ssh.listSessions().length,
    recentEvents
  });

  const isServerAllowed = (serverId: string): boolean => {
    if (config.allowedServerIds.length === 0) return true;
    return config.allowedServerIds.includes(serverId);
  };

  const sanitizeServer = (srv: SSHServer) => ({
    id: srv.id,
    name: srv.name,
    host: srv.host,
    port: srv.port || 22,
    username: srv.username,
    authType: srv.authType,
    group: srv.group || null,
    tags: srv.tags || []
  });

  const resolveTargetSessions = (sessionIds?: string[], serverIds?: string[]): SSHSessionSummary[] => {
    const active = deps.ssh.listSessions().filter((s) => s.connected && isServerAllowed(s.serverId));
    if (sessionIds && sessionIds.length > 0) {
      const wanted = new Set(sessionIds);
      return active.filter((s) => wanted.has(s.sessionId));
    }
    if (serverIds && serverIds.length > 0) {
      const wanted = new Set(serverIds);
      return active.filter((s) => wanted.has(s.serverId));
    }
    return [];
  };

  const handleMethod = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    const vault = deps.getVault();

    if (method === 'list_servers') {
      if (!vault) {
        pushAudit('list_servers', 'vault', 'error', 'Bóveda bloqueada');
        throw new Error('La bóveda de RellySSH está bloqueada. Desbloqueala en la app.');
      }
      const servers = vault.servers.filter((s) => isServerAllowed(s.id)).map(sanitizeServer);
      pushAudit('list_servers', `${servers.length} servidores`, 'ok');
      return { servers };
    }

    if (method === 'list_sessions') {
      const sessions = deps.ssh.listSessions().filter((s) => isServerAllowed(s.serverId));
      pushAudit('list_sessions', `${sessions.length} sesiones`, 'ok');
      return { sessions };
    }

    if (method === 'connect_server') {
      if (!vault) {
        pushAudit('connect_server', '-', 'error', 'Bóveda bloqueada');
        throw new Error('La bóveda de RellySSH está bloqueada.');
      }
      const serverIds = Array.isArray(params.serverIds)
        ? params.serverIds.filter((x): x is string => typeof x === 'string')
        : typeof params.serverId === 'string'
          ? [params.serverId]
          : [];
      if (serverIds.length === 0) {
        throw new Error('Indicá serverId o serverIds.');
      }
      const reuseExisting = params.reuseExisting !== false;
      const existing = deps.ssh.listSessions();

      const results = await Promise.all(serverIds.map(async (srvId) => {
        if (!isServerAllowed(srvId)) {
          pushAudit('connect_server', srvId, 'blocked', 'Servidor fuera de la lista permitida');
          return { serverId: srvId, success: false, error: 'Servidor no habilitado para acceso MCP.' };
        }
        const srv = vault.servers.find((s) => s.id === srvId);
        if (!srv) {
          pushAudit('connect_server', srvId, 'error', 'No encontrado en bóveda');
          return { serverId: srvId, success: false, error: 'Servidor no encontrado en la bóveda.' };
        }
        if (reuseExisting) {
          const active = existing.find((s) => s.serverId === srvId && s.connected);
          if (active) {
            pushAudit('connect_server', srv.name, 'ok', 'Sesión reutilizada');
            return { serverId: srvId, serverName: srv.name, sessionId: active.sessionId, reused: true, success: true };
          }
        }
        const key = srv.authType === 'key' && srv.keyId
          ? vault.keys.find((k) => k.id === srv.keyId)
          : undefined;
        const sessionId = `mcp-${srv.id}-${crypto.randomUUID().slice(0, 8)}`;
        const res = await deps.ssh.connect(sessionId, srv, key);
        pushAudit('connect_server', srv.name, res.success ? 'ok' : 'error', res.error);
        return {
          serverId: srv.id,
          serverName: srv.name,
          sessionId: res.success ? sessionId : undefined,
          reused: false,
          ...res
        };
      }));

      return { results };
    }

    if (method === 'disconnect_session') {
      const sessionIds = Array.isArray(params.sessionIds)
        ? params.sessionIds.filter((x): x is string => typeof x === 'string')
        : typeof params.sessionId === 'string'
          ? [params.sessionId]
          : [];
      if (sessionIds.length === 0) throw new Error('Indicá sessionId o sessionIds.');
      const allowed = new Set(
        deps.ssh.listSessions().filter((s) => isServerAllowed(s.serverId)).map((s) => s.sessionId)
      );
      const closed: string[] = [];
      for (const sid of sessionIds) {
        if (allowed.has(sid)) {
          deps.ssh.disconnect(sid);
          closed.push(sid);
        }
      }
      pushAudit('disconnect_session', `${closed.length} sesión(es)`, 'ok');
      return { closed };
    }

    if (method === 'read_terminal_output') {
      const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
      const maxChars = typeof params.maxChars === 'number' ? params.maxChars : 8000;
      const summary = deps.ssh.listSessions().find((s) => s.sessionId === sessionId);
      if (!summary || !isServerAllowed(summary.serverId)) {
        pushAudit('read_terminal_output', sessionId || '-', 'blocked', 'Sesión no disponible o no permitida');
        throw new Error('Sesión no encontrada o no habilitada para MCP.');
      }
      const res = deps.ssh.getSessionOutput(sessionId, maxChars);
      pushAudit('read_terminal_output', summary.serverName, res.found ? 'ok' : 'error');
      return { sessionId, serverName: summary.serverName, host: summary.host, output: res.output };
    }

    if (method === 'exec_command') {
      const command = typeof params.command === 'string' ? params.command : '';
      if (!command.trim()) throw new Error('El comando no puede estar vacío.');
      if (config.readOnly) {
        pushAudit('exec_command', command.slice(0, 48), 'blocked', 'Modo solo lectura activo');
        throw new Error('El servidor MCP está en modo solo lectura.');
      }
      const sessionIds = Array.isArray(params.sessionIds)
        ? params.sessionIds.filter((x): x is string => typeof x === 'string')
        : typeof params.sessionId === 'string'
          ? [params.sessionId]
          : undefined;
      const serverIds = Array.isArray(params.serverIds)
        ? params.serverIds.filter((x): x is string => typeof x === 'string')
        : typeof params.serverId === 'string'
          ? [params.serverId]
          : undefined;
      const timeoutMs = typeof params.timeoutMs === 'number' ? params.timeoutMs : 30000;

      const targets = resolveTargetSessions(sessionIds, serverIds);
      if (targets.length === 0) {
        pushAudit('exec_command', command.slice(0, 48), 'error', 'Sin sesiones destino');
        throw new Error('No hay sesiones activas habilitadas que coincidan con los destinos indicados.');
      }

      const results = await Promise.all(targets.map((t) => deps.ssh.exec(t.sessionId, command, timeoutMs)));
      const label = targets.map((t) => t.serverName).join(', ');
      const allOk = results.every((r) => r.success);
      pushAudit('exec_command', `${label} (${targets.length})`, allOk ? 'ok' : 'error', command.slice(0, 80));
      return { broadcastCount: results.length, results };
    }

    if (method === 'send_terminal_input') {
      const input = typeof params.input === 'string' ? params.input : '';
      if (!input) throw new Error('Indicá el texto a enviar.');
      if (config.readOnly) {
        pushAudit('send_terminal_input', '-', 'blocked', 'Modo solo lectura activo');
        throw new Error('El servidor MCP está en modo solo lectura.');
      }
      const sessionIds = Array.isArray(params.sessionIds)
        ? params.sessionIds.filter((x): x is string => typeof x === 'string')
        : typeof params.sessionId === 'string'
          ? [params.sessionId]
          : undefined;
      const serverIds = Array.isArray(params.serverIds)
        ? params.serverIds.filter((x): x is string => typeof x === 'string')
        : typeof params.serverId === 'string'
          ? [params.serverId]
          : undefined;
      const appendNewline = params.appendNewline === true;
      const payload = appendNewline && !input.endsWith('\n') && !input.endsWith('\r') ? `${input}\n` : input;

      const targets = resolveTargetSessions(sessionIds, serverIds);
      if (targets.length === 0) {
        pushAudit('send_terminal_input', '-', 'error', 'Sin sesiones destino');
        throw new Error('No hay sesiones activas habilitadas para recibir entrada.');
      }
      for (const target of targets) {
        deps.ssh.sendData(target.sessionId, payload);
      }
      const label = targets.map((t) => t.serverName).join(', ');
      pushAudit('send_terminal_input', `${label} (${targets.length})`, 'ok');
      return { sentTo: targets.map((t) => ({ sessionId: t.sessionId, serverName: t.serverName, host: t.host })) };
    }

    throw new Error(`Método MCP desconocido: ${method}`);
  };

  const cleanupFiles = async () => {
    if (process.platform !== 'win32') {
      await fs.unlink(socketPath).catch(() => {});
    }
    await fs.unlink(connectionFilePath).catch(() => {});
  };

  const start = async () => {
    if (server) return;
    await cleanupFiles();
    authToken = crypto.randomBytes(32).toString('hex');

    await new Promise<void>((resolve, reject) => {
      const srv = net.createServer((socket) => {
        let buffer = '';
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => {
          buffer += chunk;
          let idx: number;
          while ((idx = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (!line) continue;
            void (async () => {
              let reqId = '';
              try {
                const req = JSON.parse(line) as BridgeRequest;
                reqId = req.id || '';
                const provided = typeof req.token === 'string' ? Buffer.from(req.token) : Buffer.alloc(0);
                const expected = authToken ? Buffer.from(authToken) : Buffer.alloc(0);
                if (expected.length === 0 || provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
                  const res: BridgeResponse = { id: reqId, ok: false, error: 'Token MCP inválido.' };
                  socket.write(`${JSON.stringify(res)}\n`);
                  return;
                }
                const result = await handleMethod(req.method, req.params);
                const res: BridgeResponse = { id: reqId, ok: true, result };
                socket.write(`${JSON.stringify(res)}\n`);
              } catch (err: unknown) {
                const res: BridgeResponse = {
                  id: reqId,
                  ok: false,
                  error: err instanceof Error ? err.message : 'Error interno en el puente MCP.'
                };
                socket.write(`${JSON.stringify(res)}\n`);
              }
            })();
          }
        });
      });

      srv.once('error', reject);
      srv.listen(socketPath, async () => {
        try {
          if (process.platform !== 'win32') {
            await fs.chmod(socketPath, 0o600);
          }
          await fs.writeFile(
            connectionFilePath,
            JSON.stringify({ socketPath, token: authToken }, null, 2),
            { encoding: 'utf8', mode: 0o600 }
          );
          server = srv;
          resolve();
        } catch (err) {
          srv.close();
          reject(err);
        }
      });
    });
  };

  const stop = async () => {
    authToken = null;
    if (server) {
      const current = server;
      server = null;
      await new Promise<void>((resolve) => current.close(() => resolve()));
    }
    await cleanupFiles();
  };

  const updateConfig = async (patch: Partial<MCPConfig>): Promise<MCPStatus> => {
    const next: MCPConfig = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : config.enabled,
      readOnly: typeof patch.readOnly === 'boolean' ? patch.readOnly : config.readOnly,
      allowedServerIds: Array.isArray(patch.allowedServerIds)
        ? patch.allowedServerIds.filter((id): id is string => typeof id === 'string')
        : config.allowedServerIds
    };
    config = next;
    if (config.enabled) {
      await start();
    } else {
      await stop();
    }
    const status = getStatus();
    deps.onStatusChange?.(status);
    return status;
  };

  return {
    getStatus,
    updateConfig,
    stop,
    /** Expuesto para pruebas unitarias de lógica sin socket. */
    _handleMethodForTest: handleMethod
  };
}
