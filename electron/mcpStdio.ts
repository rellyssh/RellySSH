import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

interface ConnectionInfo {
  socketPath: string;
  token: string;
}

function getDefaultConnectionPaths(): string[] {
  const candidates: string[] = [];
  const envPath = process.env.RELLYSSH_MCP_CONNECTION;
  if (envPath) candidates.push(envPath);

  const flagIdx = process.argv.indexOf('--connection');
  if (flagIdx !== -1 && process.argv[flagIdx + 1]) {
    candidates.push(process.argv[flagIdx + 1]);
  }

  const home = os.homedir();
  if (process.platform === 'darwin') {
    candidates.push(path.join(home, 'Library', 'Application Support', 'rellyssh', 'mcp-connection.json'));
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    candidates.push(path.join(appData, 'rellyssh', 'mcp-connection.json'));
  } else {
    const configHome = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    candidates.push(path.join(configHome, 'rellyssh', 'mcp-connection.json'));
  }
  return candidates;
}

async function loadConnectionInfo(): Promise<ConnectionInfo> {
  const paths = getDefaultConnectionPaths();
  for (const p of paths) {
    try {
      const raw = await fs.readFile(p, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ConnectionInfo>;
      if (parsed.socketPath && parsed.token) {
        return { socketPath: parsed.socketPath, token: parsed.token };
      }
    } catch {
      // Try next candidate
    }
  }
  throw new Error(
    'RellySSH MCP no está activo. Abrí Terminal RellySSH, desbloqueá la bóveda y activá "MCP IA" en la barra lateral.'
  );
}

async function callBridge(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  const { socketPath, token } = await loadConnectionInfo();
  const id = crypto.randomUUID();

  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = '';
    let settled = false;

    const finish = (err?: Error, result?: unknown) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(result);
    };

    socket.setEncoding('utf8');
    socket.on('connect', () => {
      socket.write(`${JSON.stringify({ id, token, method, params })}\n`);
    });

    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const idx = buffer.indexOf('\n');
      if (idx === -1) return;
      const line = buffer.slice(0, idx).trim();
      try {
        const res = JSON.parse(line) as { id: string; ok: boolean; result?: unknown; error?: string };
        if (!res.ok) {
          finish(new Error(res.error || 'Error en el puente RellySSH MCP.'));
        } else {
          finish(undefined, res.result);
        }
      } catch (parseErr) {
        finish(parseErr instanceof Error ? parseErr : new Error('Respuesta inválida del puente MCP.'));
      }
    });

    socket.on('error', (err) => {
      finish(new Error(`No se pudo conectar con RellySSH (${err.message}). Verificá que la app esté abierta y MCP activo.`));
    });
  });
}

function asTextResult(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }]
  };
}

function asErrorResult(err: unknown) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }]
  };
}

async function main() {
  const server = new McpServer({
    name: 'rellyssh-mcp',
    version: '1.4.0'
  });

  server.registerTool(
    'list_servers',
    {
      description: 'Lista los servidores SSH guardados en la bóveda desbloqueada de RellySSH (sin exponer contraseñas ni claves privadas).'
    },
    async () => {
      try {
        return asTextResult(await callBridge('list_servers'));
      } catch (err) {
        return asErrorResult(err);
      }
    }
  );

  server.registerTool(
    'list_sessions',
    {
      description: 'Lista las sesiones SSH actualmente conectadas en RellySSH.'
    },
    async () => {
      try {
        return asTextResult(await callBridge('list_sessions'));
      } catch (err) {
        return asErrorResult(err);
      }
    }
  );

  server.registerTool(
    'connect_server',
    {
      description: 'Conecta uno o varios servidores SSH de la bóveda usando verificación de huella. Reutiliza sesiones existentes salvo que reuseExisting sea false.',
      inputSchema: {
        serverId: z.string().optional().describe('ID de un servidor de list_servers'),
        serverIds: z.array(z.string()).optional().describe('Lista de IDs de servidores para conectar en paralelo'),
        reuseExisting: z.boolean().optional().describe('Reutilizar una sesión conectada si ya existe (por defecto true)')
      }
    },
    async (args) => {
      try {
        return asTextResult(await callBridge('connect_server', args));
      } catch (err) {
        return asErrorResult(err);
      }
    }
  );

  server.registerTool(
    'disconnect_session',
    {
      description: 'Cierra una o varias sesiones SSH activas por sessionId.',
      inputSchema: {
        sessionId: z.string().optional().describe('ID de sesión a cerrar'),
        sessionIds: z.array(z.string()).optional().describe('Lista de sessionIds a cerrar')
      }
    },
    async (args) => {
      try {
        return asTextResult(await callBridge('disconnect_session', args));
      } catch (err) {
        return asErrorResult(err);
      }
    }
  );

  server.registerTool(
    'exec_command',
    {
      description: 'Ejecuta un comando en uno o varios equipos conectados (modo broadcast en paralelo) y devuelve stdout, stderr y exitCode por equipo.',
      inputSchema: {
        command: z.string().min(1).describe('Comando shell a ejecutar en los equipos destino'),
        sessionId: z.string().optional().describe('ID de sesión destino'),
        sessionIds: z.array(z.string()).optional().describe('Lista de sessionIds destino para broadcast'),
        serverId: z.string().optional().describe('ID de servidor conectado destino'),
        serverIds: z.array(z.string()).optional().describe('Lista de serverIds conectados destino para broadcast'),
        timeoutMs: z.number().int().min(1000).max(120000).optional().describe('Timeout por equipo en ms (por defecto 30000)')
      }
    },
    async (args) => {
      try {
        return asTextResult(await callBridge('exec_command', args));
      } catch (err) {
        return asErrorResult(err);
      }
    }
  );

  server.registerTool(
    'send_terminal_input',
    {
      description: 'Envía texto o teclas a la terminal interactiva de una o varias sesiones SSH activas (broadcast PTY).',
      inputSchema: {
        input: z.string().min(1).describe('Texto o secuencia a enviar a la terminal'),
        sessionId: z.string().optional().describe('ID de sesión destino'),
        sessionIds: z.array(z.string()).optional().describe('Lista de sessionIds destino para broadcast'),
        serverId: z.string().optional().describe('ID de servidor conectado destino'),
        serverIds: z.array(z.string()).optional().describe('Lista de serverIds conectados destino'),
        appendNewline: z.boolean().optional().describe('Agregar salto de línea al final si no termina en \\n o \\r')
      }
    },
    async (args) => {
      try {
        return asTextResult(await callBridge('send_terminal_input', args));
      } catch (err) {
        return asErrorResult(err);
      }
    }
  );

  server.registerTool(
    'read_terminal_output',
    {
      description: 'Lee la salida reciente del buffer de una sesión SSH interactiva abierta.',
      inputSchema: {
        sessionId: z.string().describe('ID de sesión de list_sessions'),
        maxChars: z.number().int().min(256).max(65536).optional().describe('Máximo de caracteres finales a devolver (por defecto 8000)')
      }
    },
    async (args) => {
      try {
        return asTextResult(await callBridge('read_terminal_output', args));
      } catch (err) {
        return asErrorResult(err);
      }
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
