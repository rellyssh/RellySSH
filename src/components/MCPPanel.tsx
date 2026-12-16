import React, { useState } from 'react';
import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Checkbox,
  Code,
  Flex,
  Heading,
  ScrollArea,
  Separator,
  Switch,
  Text
} from '@radix-ui/themes';
import { Bot, Check, Copy, Radio, ShieldAlert, ShieldCheck, Terminal } from 'lucide-react';
import type { MCPConfig, MCPStatus, SSHServer } from '../types';

interface MCPPanelProps {
  status: MCPStatus | null;
  servers: SSHServer[];
  onUpdateConfig: (patch: Partial<MCPConfig>) => Promise<void>;
}

export const MCPPanel: React.FC<MCPPanelProps> = ({ status, servers, onUpdateConfig }) => {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  const enabled = status?.enabled ?? false;
  const readOnly = status?.readOnly ?? false;
  const allowedIds = status?.allowedServerIds ?? [];
  const restrictServers = allowedIds.length > 0;

  const clientConfigJson = status
    ? JSON.stringify(
        {
          mcpServers: {
            rellyssh: {
              command: status.nodeExecutablePath || 'node',
              args: [status.bridgeScriptPath, '--connection', status.connectionFilePath]
            }
          }
        },
        null,
        2
      )
    : '';

  const applyConfig = async (patch: Partial<MCPConfig>) => {
    setBusy(true);
    try {
      await onUpdateConfig(patch);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleServerAllow = (serverId: string, checked: boolean) => {
    const base = restrictServers ? allowedIds : servers.map((s) => s.id);
    const next = checked
      ? Array.from(new Set([...base, serverId]))
      : base.filter((id) => id !== serverId);
    void applyConfig({ allowedServerIds: next });
  };

  const handleCopy = async () => {
    if (!clientConfigJson) return;
    await navigator.clipboard.writeText(clientConfigJson);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <ScrollArea style={{ height: '100%' }}>
      <Flex direction="column" gap="4" p="5" style={{ maxWidth: 880 }}>
        <Flex align="center" justify="between" wrap="wrap" gap="3">
          <Flex align="center" gap="3">
            <Box
              p="2"
              style={{
                borderRadius: 10,
                background: enabled ? 'rgba(16, 185, 129, 0.14)' : 'var(--gray-3)',
                color: enabled ? 'var(--green-11)' : 'var(--gray-11)'
              }}
            >
              <Bot size={22} />
            </Box>
            <Box>
              <Heading size="5">Servidor MCP para IA</Heading>
              <Text size="2" color="gray">
                Control local de equipos SSH y ejecución en modo broadcast sin exponer credenciales de la bóveda.
              </Text>
            </Box>
          </Flex>

          <Flex align="center" gap="3">
            <Badge size="2" color={enabled ? 'green' : 'gray'} variant="soft">
              {enabled ? 'Activo' : 'Inactivo'}
            </Badge>
            <Switch
              size="3"
              checked={enabled}
              disabled={busy}
              onCheckedChange={(checked) => void applyConfig({ enabled: checked })}
            />
          </Flex>
        </Flex>

        <Callout.Root color={enabled ? 'green' : 'blue'} variant="surface">
          <Callout.Icon>
            {enabled ? <ShieldCheck size={16} /> : <ShieldAlert size={16} />}
          </Callout.Icon>
          <Callout.Text>
            {enabled
              ? 'El puente local está escuchando con token efímero (permisos 0600). La IA nunca recibe contraseñas ni llaves privadas.'
              : 'Activá el interruptor para generar el socket local y habilitar herramientas como exec_command (broadcast) y send_terminal_input.'}
          </Callout.Text>
        </Callout.Root>

        <Card>
          <Flex direction="column" gap="3">
            <Flex align="center" justify="between">
              <Box>
                <Text weight="medium" size="3" as="div">
                  Modo solo lectura
                </Text>
                <Text size="2" color="gray">
                  Permite listar servidores/sesiones y leer salida de terminal, pero bloquea exec_command y envío de teclado.
                </Text>
              </Box>
              <Switch
                checked={readOnly}
                disabled={busy}
                onCheckedChange={(checked) => void applyConfig({ readOnly: checked })}
              />
            </Flex>

            <Separator size="4" />

            <Flex align="center" justify="between">
              <Box>
                <Text weight="medium" size="3" as="div">
                  Restringir servidores habilitados
                </Text>
                <Text size="2" color="gray">
                  Si está desactivado, la IA puede operar sobre cualquier servidor de esta bóveda.
                </Text>
              </Box>
              <Switch
                checked={restrictServers}
                disabled={busy || servers.length === 0}
                onCheckedChange={(checked) =>
                  void applyConfig({
                    allowedServerIds: checked ? servers.slice(0, 1).map((s) => s.id) : []
                  })
                }
              />
            </Flex>

            {restrictServers && (
              <Flex direction="column" gap="2" pl="2" pt="1">
                {servers.map((srv) => {
                  const checked = allowedIds.includes(srv.id);
                  return (
                    <Flex key={srv.id} align="center" gap="2">
                      <Checkbox
                        checked={checked}
                        disabled={busy}
                        onCheckedChange={(val) => handleToggleServerAllow(srv.id, val === true)}
                      />
                      <Text size="2">
                        {srv.name}{' '}
                        <Text color="gray" size="1">
                          ({srv.username}@{srv.host}:{srv.port || 22})
                        </Text>
                      </Text>
                    </Flex>
                  );
                })}
              </Flex>
            )}
          </Flex>
        </Card>

        <Card>
          <Flex direction="column" gap="2">
            <Flex align="center" justify="between">
              <Flex align="center" gap="2">
                <Terminal size={16} />
                <Text weight="medium" size="3">
                  Configuración para cliente MCP (OpenBot / Cursor / Claude)
                </Text>
              </Flex>
              <Button size="1" variant="soft" onClick={() => void handleCopy()} disabled={!clientConfigJson}>
                {copied ? <Check size={13} /> : <Copy size={13} />}
                {copied ? 'Copiado' : 'Copiar JSON'}
              </Button>
            </Flex>
            <Text size="2" color="gray">
              Herramientas expuestas: <Code>list_servers</Code>, <Code>list_sessions</Code>,{' '}
              <Code>connect_server</Code>, <Code>disconnect_session</Code>, <Code>exec_command</Code> (broadcast),{' '}
              <Code>send_terminal_input</Code> (broadcast PTY) y <Code>read_terminal_output</Code>.
            </Text>
            <Box
              p="3"
              style={{
                background: 'var(--gray-2)',
                borderRadius: 8,
                fontFamily: 'monospace',
                fontSize: 12,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all'
              }}
            >
              {clientConfigJson || 'Cargando rutas del puente MCP...'}
            </Box>
          </Flex>
        </Card>

        <Card>
          <Flex direction="column" gap="2">
            <Flex align="center" justify="between">
              <Flex align="center" gap="2">
                <Radio size={16} />
                <Text weight="medium" size="3">
                  Actividad reciente de IA
                </Text>
              </Flex>
              <Badge variant="soft" color="gray">
                {status?.activeSessionsCount ?? 0} sesión(es) SSH activa(s)
              </Badge>
            </Flex>

            {(!status || status.recentEvents.length === 0) ? (
              <Text size="2" color="gray">
                Todavía no hay llamadas MCP registradas en esta sesión.
              </Text>
            ) : (
              <Flex direction="column" gap="2" pt="1">
                {status.recentEvents.map((ev) => (
                  <Flex
                    key={ev.id}
                    align="center"
                    justify="between"
                    p="2"
                    style={{ background: 'var(--gray-2)', borderRadius: 6 }}
                  >
                    <Flex align="center" gap="2" wrap="wrap">
                      <Badge
                        size="1"
                        color={ev.status === 'ok' ? 'green' : ev.status === 'blocked' ? 'amber' : 'red'}
                      >
                        {ev.status}
                      </Badge>
                      <Code size="1">{ev.tool}</Code>
                      <Text size="2">{ev.target}</Text>
                      {ev.detail && (
                        <Text size="1" color="gray">
                          · {ev.detail}
                        </Text>
                      )}
                    </Flex>
                    <Text size="1" color="gray">
                      {new Date(ev.timestamp).toLocaleTimeString()}
                    </Text>
                  </Flex>
                ))}
              </Flex>
            )}
          </Flex>
        </Card>
      </Flex>
    </ScrollArea>
  );
};
