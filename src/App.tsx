import React, { useState, useEffect, useRef } from 'react';
import {
  Flex,
  Box,
  Heading,
  Text,
  Button,
  IconButton,
  Badge,
  Card,
  ScrollArea,
  Tooltip,
  DropdownMenu,
  Separator,
  TextField
} from '@radix-ui/themes';
import {
  Server,
  Plus,
  Terminal,
  KeyRound,
  Trash2,
  Lock,
  Download,
  Edit2,
  MoreVertical,
  Layers,
  Shield,
  ExternalLink,
  Copy,
  X,
  Search,
  CheckCircle2,
  Cloud,
  Check,
  FolderGit2,
  Sparkles,
  RefreshCw,
  LayoutGrid,
  Radio,
  Columns,
  Bot
} from 'lucide-react';
import { GitHubLogoIcon } from '@radix-ui/react-icons';
import type { VaultData, SSHServer, SSHKey, MCPConfig, MCPStatus } from './types';
import { UnlockScreen } from './components/UnlockScreen';
import { ServerModal } from './components/ServerModal';
import { KeyModal } from './components/KeyModal';
import { TerminalTab } from './components/TerminalTab';
import { GitHubSyncPanel } from './components/GitHubSyncPanel';
import { UpdatePanel } from './components/UpdatePanel';
import { MCPPanel } from './components/MCPPanel';
import { getGitHubConfig, saveGitHubConfig, pushVaultToGitHub } from './services/githubSync';
import { checkForUpdates, CURRENT_APP_VERSION, type UpdateCheckResult } from './services/updateChecker';
import {
  createMosaic, getBroadcastTargets, getSplitEdge, getTileBounds, moveTerminal, removeTile, splitTile,
  type SplitEdge, type TerminalSplit
} from './utils/terminalWorkspace';
import logoSvg from './assets/logo.svg';

interface OpenSession {
  sessionId: string;
  name: string;
  isLocal?: boolean;
  server?: SSHServer;
}

export default function App() {
  const [vault, setVault] = useState<VaultData | null>(null);
  const [currentPath, setCurrentPath] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'servers' | 'keys' | 'github' | 'updates' | 'mcp'>('servers');
  const [mcpStatus, setMcpStatus] = useState<MCPStatus | null>(null);
  const [showMigrationBanner, setShowMigrationBanner] = useState<boolean>(false);
  const [serverSearch, setServerSearch] = useState<string>('');
  const [selectedGroup, setSelectedGroup] = useState<string>('ALL');
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Revisor de Actualizaciones y Hashes
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [dismissedUpdateBanner, setDismissedUpdateBanner] = useState<boolean>(false);

  // Modals
  const [isServerModalOpen, setIsServerModalOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<SSHServer | null>(null);
  const [isKeyModalOpen, setIsKeyModalOpen] = useState(false);

  // Active SSH & local terminal sessions
  const [sessions, setSessions] = useState<OpenSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);

  const [mosaic, setMosaic] = useState<TerminalSplit | null>(null);
  const [broadcastEnabled, setBroadcastEnabled] = useState(false);
  const [excludedBroadcastIds, setExcludedBroadcastIds] = useState<string[]>([]);
  const draggedSessionId = useRef<string | null>(null);
  const [dropPreview, setDropPreview] = useState<{ target: string; edge: SplitEdge | 'tab' } | null>(null);

  const tileBounds = getTileBounds(mosaic);
  const visibleTiles = activeSessionId && tileBounds.has(activeSessionId)
    ? sessions.filter(({ sessionId }) => tileBounds.has(sessionId))
    : [];
  const isGridMode = visibleTiles.length >= 2;
  const eligibleTiles = visibleTiles.filter(({ sessionId }) => !excludedBroadcastIds.includes(sessionId));
  const canBroadcast = isGridMode && eligibleTiles.length >= 2;
  const isBroadcasting = broadcastEnabled && canBroadcast;

  const terminalAreaRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Comprobación de actualizaciones en segundo plano al iniciar
  useEffect(() => {
    checkForUpdates().then((res) => {
      if (res.success && res.hasUpdate) {
        setUpdateInfo(res);
      }
    }).catch(() => {});
  }, []);

  const showToast = (message: string) => {
    setToastMessage(message);
    setTimeout(() => {
      setToastMessage((prev) => (prev === message ? null : prev));
    }, 3200);
  };

  const handleUnlock = (data: VaultData, path: string, isLegacyV1?: boolean) => {
    setVault(data);
    setCurrentPath(path);
    if (isLegacyV1) {
      setShowMigrationBanner(true);
    }
    showToast('Bóveda descifrada correctamente.');
  };

  const handleMigrateToV2 = async () => {
    if (!vault) return;
    try {
      await window.electronAPI.saveVault(vault, currentPath || undefined, undefined, 'strong');
      setShowMigrationBanner(false);
      showToast('¡Bóveda migrada con éxito al formato V2 (Argon2id + AES-256-GCM + DEK)!');
    } catch (err: any) {
      showToast(`Error en la migración: ${err.message}`);
    }
  };

  const handleLock = () => {
    setVault(null);
    setCurrentPath('');
    setSessions([]);
    setExcludedBroadcastIds([]);
    setMosaic(null);
    hideTerminals();
    void window.electronAPI.lockVault?.();
    showToast('Bóveda bloqueada con éxito.');
  };

  useEffect(() => {
    let active = true;
    void window.electronAPI.getMCPStatus?.().then((st) => {
      if (active && st) setMcpStatus(st);
    });
    const unsubscribe = window.electronAPI.onMCPStatus?.((st) => {
      if (active) setMcpStatus(st);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  const handleUpdateMCPConfig = async (patch: Partial<MCPConfig>) => {
    const next = await window.electronAPI.updateMCPConfig?.(patch);
    if (next) setMcpStatus(next);
  };

  const persistVault = async (updated: VaultData) => {
    setVault(updated);
    await window.electronAPI.saveVault(updated, currentPath || undefined);

    // Auto-sync con GitHub si está configurado
    const ghConfig = getGitHubConfig();
    if (ghConfig?.autoSync && ghConfig.token) {
      try {
        const raw = await window.electronAPI.getRawVault(currentPath || undefined);
        if (raw) {
          const res = await pushVaultToGitHub(ghConfig, raw);
          if (res.success) {
            saveGitHubConfig({
              ...ghConfig,
              repoUrl: res.repoUrl || ghConfig.repoUrl,
              lastCommitSha: res.commitSha || ghConfig.lastCommitSha,
              gistId: res.gistId || ghConfig.gistId,
              gistUrl: res.gistUrl || ghConfig.gistUrl,
              lastSyncTime: res.updatedAt || new Date().toISOString(),
              lastSyncAction: 'push'
            });
          }
        }
      } catch (e) {
        console.warn('Auto-sync error:', e);
      }
    }
  };

  const handleSaveServer = async (server: SSHServer) => {
    if (!vault) return;
    const exists = vault.servers.some((s) => s.id === server.id);
    let updatedServers: SSHServer[];
    if (exists) {
      updatedServers = vault.servers.map((s) => (s.id === server.id ? server : s));
      showToast(`Servidor "${server.name}" actualizado.`);
    } else {
      updatedServers = [...vault.servers, server];
      showToast(`Servidor "${server.name}" guardado.`);
    }
    await persistVault({ ...vault, servers: updatedServers });
    setEditingServer(null);
  };

  const handleDuplicateServer = async (server: SSHServer) => {
    if (!vault) return;
    const duplicated: SSHServer = {
      ...server,
      id: crypto.randomUUID(),
      name: `${server.name} (Copia)`,
      createdAt: new Date().toISOString()
    };
    const updatedServers = [...vault.servers, duplicated];
    await persistVault({ ...vault, servers: updatedServers });
    showToast(`Servidor "${server.name}" duplicado.`);
  };

  const handleDeleteServer = async (id: string) => {
    if (!vault) return;
    const server = vault.servers.find((s) => s.id === id);
    const updatedServers = vault.servers.filter((s) => s.id !== id);
    await persistVault({ ...vault, servers: updatedServers });
    showToast(`Servidor "${server?.name || id}" eliminado.`);
  };

  const handleSaveKey = async (key: SSHKey) => {
    if (!vault) return;
    const exists = vault.keys.some((k) => k.id === key.id);
    let updatedKeys: SSHKey[];
    if (exists) {
      updatedKeys = vault.keys.map((k) => (k.id === key.id ? key : k));
      showToast(`Clave SSH "${key.name}" actualizada.`);
    } else {
      updatedKeys = [...vault.keys, key];
      showToast(`Clave SSH "${key.name}" guardada en la bóveda.`);
    }
    await persistVault({ ...vault, keys: updatedKeys });
  };

  const handleDeleteKey = async (id: string) => {
    if (!vault) return;
    const key = vault.keys.find((k) => k.id === id);
    const updatedKeys = vault.keys.filter((k) => k.id !== id);
    await persistVault({ ...vault, keys: updatedKeys });
    showToast(`Clave SSH "${key?.name || id}" eliminada.`);
  };

  const handleConnect = (server: SSHServer) => {
    const sessionId = crypto.randomUUID();
    setSessions((prev) => [...prev, { sessionId, name: server.name, server }]);
    setBroadcastEnabled(false);
    setActiveSessionId(sessionId);
  };

  const handleOpenLocalTerminal = () => {
    const sessionId = crypto.randomUUID();
    const count = sessions.filter((p) => p.isLocal).length + 1;
    setSessions((prev) => [...prev, { sessionId, name: `Local #${count}`, isLocal: true }]);
    setBroadcastEnabled(false);
    setActiveSessionId(sessionId);
  };

  const hideTerminals = () => {
    setBroadcastEnabled(false);
    setActiveSessionId(null);
  };

  const activateSession = (sessionId: string) => {
    if (!tileBounds.has(sessionId)) setBroadcastEnabled(false);
    setActiveSessionId(sessionId);
  };

  const handleCloseSession = (sessionId: string) => {
    const remaining = sessions.filter((session) => session.sessionId !== sessionId);
    const nextMosaic = mosaic ? removeTile(mosaic, sessionId) : null;
    const remainingTiles = [...getTileBounds(nextMosaic).keys()];
    setSessions(remaining);
    setMosaic(remainingTiles.length >= 2 ? nextMosaic : null);
    if (activeSessionId === sessionId) {
      setActiveSessionId((isGridMode ? remainingTiles.at(-1) : undefined) ?? remaining.at(-1)?.sessionId ?? null);
    }
    if (eligibleTiles.filter((session) => session.sessionId !== sessionId).length < 2) {
      setBroadcastEnabled(false);
    }
    setExcludedBroadcastIds((prev) => prev.filter((id) => id !== sessionId));
  };

  const handleToggleLayoutMode = () => {
    if (sessions.length < 2) return;
    setBroadcastEnabled(false);
    setMosaic(isGridMode ? null : createMosaic(sessions.map(({ sessionId }) => sessionId)));
    if (!activeSessionId) setActiveSessionId(sessions[0].sessionId);
  };

  const handleToggleBroadcast = () => {
    if (!canBroadcast) return;
    setBroadcastEnabled(!broadcastEnabled);
    terminalAreaRef.current?.querySelector<HTMLElement>('[data-active-terminal] .xterm-helper-textarea')?.focus();
  };

  const handleToggleBroadcastSession = (sessionId: string) => {
    const wasExcluded = excludedBroadcastIds.includes(sessionId);
    if (!wasExcluded && eligibleTiles.length <= 2) setBroadcastEnabled(false);
    setExcludedBroadcastIds((prev) =>
      wasExcluded ? prev.filter((id) => id !== sessionId) : [...prev, sessionId]
    );
  };

  const handleTerminalUserInput = (sourceSessionId: string, data: string) => {
    for (const session of getBroadcastTargets(visibleTiles, excludedBroadcastIds, sourceSessionId, isBroadcasting)) {
      if (session.isLocal) {
        window.electronAPI.sendLocalData(session.sessionId, data);
      } else {
        window.electronAPI.sendSSHData(session.sessionId, data);
      }
    }
  };

  const finishTabDrag = () => {
    draggedSessionId.current = null;
    setDropPreview(null);
  };

  const handleTabDrop = (event: React.DragEvent, target: string) => {
    const source = draggedSessionId.current;
    if (!source || source === target) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const before = event.clientX < rect.left + rect.width / 2;
    setSessions((previous) => {
      const byId = new Map(previous.map((session) => [session.sessionId, session]));
      return moveTerminal([...byId.keys()], source, target, before).map((id) => byId.get(id)!);
    });
    finishTabDrag();
  };

  const handleTileDrop = (event: React.DragEvent, target: string) => {
    const source = draggedSessionId.current;
    if (!source || source === target) return;
    event.preventDefault();
    const edge = getSplitEdge(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY);
    setMosaic(splitTile(isGridMode && mosaic ? mosaic : target, source, target, edge));
    setBroadcastEnabled(false);
    setActiveSessionId(source);
    finishTabDrag();
  };

  const handleExportVault = async () => {
    if (!vault) return;
    const target = await window.electronAPI.selectFileToSave();
    if (target) {
      await window.electronAPI.saveVault(vault, target);
      showToast(`Bóveda exportada exitosamente.`);
    }
  };

  const handleCopySSHCommand = (s: SSHServer, e: React.MouseEvent) => {
    e.stopPropagation();
    const cmd = `ssh ${s.username}@${s.host} -p ${s.port}`;
    navigator.clipboard.writeText(cmd).catch(() => {});
    showToast(`Comando copiado: ${cmd}`);
  };

  // Atajos de Teclado Globales (Productividad y Velocidad)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      const isCtrl = e.ctrlKey || e.metaKey;

      // Ctrl+K -> Enfocar búsqueda
      if (isCtrl && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setActiveTab('servers');
        hideTerminals();
        setTimeout(() => searchInputRef.current?.focus(), 50);
        return;
      }

      // Ctrl+T -> Nueva terminal local
      if (isCtrl && e.key.toLowerCase() === 't') {
        e.preventDefault();
        handleOpenLocalTerminal();
        return;
      }

      // Ctrl+N -> Nuevo servidor
      if (isCtrl && e.key.toLowerCase() === 'n' && !isInput) {
        e.preventDefault();
        setEditingServer(null);
        setIsServerModalOpen(true);
        return;
      }

      // Ctrl+W -> Cerrar pestaña activa
      if (isCtrl && e.key.toLowerCase() === 'w') {
        if (activeSessionId) {
          e.preventDefault();
          handleCloseSession(activeSessionId);
        }
        return;
      }

      // Ctrl+L -> Bloquear bóveda
      if (isCtrl && e.key.toLowerCase() === 'l' && !isInput) {
        e.preventDefault();
        handleLock();
        return;
      }

      // Ctrl+Shift+G -> Alternar vista mosaico / pestaña única
      if (isCtrl && e.shiftKey && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        if (sessions.length >= 2) {
          handleToggleLayoutMode();
        } else {
          showToast('Abre al menos 2 sesiones para dividir la pantalla.');
        }
        return;
      }

      // Escape -> Limpiar búsqueda o volver al panel de servidores
      if (e.key === 'Escape') {
        if (serverSearch) {
          setServerSearch('');
        } else if (activeSessionId && !target?.closest('.xterm')) {
          hideTerminals();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeSessionId, serverSearch, sessions, mosaic]);

  useEffect(() => {
    const handleBroadcastShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey ||
          event.key.toLowerCase() !== 'b' || !canBroadcast) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) setBroadcastEnabled((enabled) => !enabled);
    };
    window.addEventListener('keydown', handleBroadcastShortcut, true);
    return () => window.removeEventListener('keydown', handleBroadcastShortcut, true);
  }, [canBroadcast]);

  // Si la bóveda está bloqueada, renderizar pantalla de bienvenida y desbloqueo
  if (!vault) {
    return <UnlockScreen onUnlock={handleUnlock} />;
  }

  // Grupos únicos disponibles
  const availableGroups = Array.from(
    new Set(vault.servers.map((s) => s.group || 'General'))
  ).sort();

  // Filtrado reactivo de servidores
  const filteredServers = vault.servers.filter((s) => {
    // Filtro por grupo
    if (selectedGroup !== 'ALL' && (s.group || 'General') !== selectedGroup) {
      return false;
    }
    // Filtro por búsqueda de texto
    if (!serverSearch.trim()) return true;
    const q = serverSearch.toLowerCase();
    return (
      s.name.toLowerCase().includes(q) ||
      s.host.toLowerCase().includes(q) ||
      s.username.toLowerCase().includes(q) ||
      (s.group && s.group.toLowerCase().includes(q)) ||
      String(s.port).includes(q)
    );
  });

  // Agrupamiento de servidores filtrados
  const serverGroups = filteredServers.reduce((acc, server) => {
    const g = server.group || 'General';
    if (!acc[g]) acc[g] = [];
    acc[g].push(server);
    return acc;
  }, {} as Record<string, SSHServer[]>);

  return (
    <Flex style={{ height: '100vh', width: '100vw', background: 'var(--color-background)', overflow: 'hidden' }}>
      {/* Toast Flotante estilizado */}
      {toastMessage && (
        <Box
          style={{
            position: 'fixed',
            bottom: 24,
            right: 24,
            zIndex: 9999,
            background: 'linear-gradient(135deg, #102d62, #087bff)',
            color: 'white',
            padding: '10px 18px',
            borderRadius: 10,
            boxShadow: '0 10px 30px rgba(0,0,0,0.6)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            fontSize: 13,
            fontWeight: 500,
            border: '1px solid rgba(255,255,255,0.15)',
            animation: 'fadeIn 0.2s ease-out'
          }}
        >
          <CheckCircle2 size={16} color="#21d4f5" />
          <span>{toastMessage}</span>
          <IconButton
            size="1"
            variant="ghost"
            color="gray"
            style={{ color: 'white', width: 18, height: 18, marginLeft: 6 }}
            onClick={() => setToastMessage(null)}
          >
            <X size={12} />
          </IconButton>
        </Box>
      )}

      {/* Sidebar Lateral */}
      <Flex
        direction="column"
        style={{
          width: 260,
          background: 'var(--gray-2)',
          borderRight: '1px solid var(--gray-4)',
          flexShrink: 0
        }}
      >
        {/* Encabezado del Sidebar */}
        <Flex align="center" justify="between" px="3" py="3" className="titlebar-drag-region" style={{ borderBottom: '1px solid var(--gray-4)' }}>
          <Flex align="center" gap="2">
            <Box style={{ width: 28, height: 28, filter: 'drop-shadow(0 0 8px rgba(33, 212, 245, 0.6))', display: 'flex', alignItems: 'center' }}>
              <img src={logoSvg} alt="Terminal RellySSH Logo" style={{ width: '100%', height: '100%' }} />
            </Box>
            <Flex direction="column">
              <Heading size="3" weight="bold" style={{ lineHeight: 1.1 }}>
                Terminal RellySSH
              </Heading>
              <Text size="1" color="gray" style={{ fontSize: 10 }}>
                v{CURRENT_APP_VERSION}
              </Text>
            </Flex>
          </Flex>

          <Tooltip content="Bloquear Bóveda (Ctrl+L)">
            <IconButton size="1" variant="ghost" color="gray" onClick={handleLock} className="no-drag">
              <Lock size={15} />
            </IconButton>
          </Tooltip>
        </Flex>

        {/* Botones de Navegación del Sidebar */}
        <Box p="2">
          <Flex direction="column" gap="1">
            <Button
              variant={activeTab === 'servers' && !activeSessionId ? 'solid' : 'ghost'}
              color="iris"
              style={{ justifyContent: 'flex-start', cursor: 'pointer' }}
              onClick={() => {
                setActiveTab('servers');
                hideTerminals();
              }}
            >
              <Server size={16} style={{ marginRight: 8 }} />
              Servidores ({vault.servers.length})
            </Button>

            <Button
              variant={activeTab === 'keys' && !activeSessionId ? 'solid' : 'ghost'}
              color="iris"
              style={{ justifyContent: 'flex-start', cursor: 'pointer' }}
              onClick={() => {
                setActiveTab('keys');
                hideTerminals();
              }}
            >
              <KeyRound size={16} style={{ marginRight: 8 }} />
              Claves SSH ({vault.keys.length})
            </Button>

            <Button
              variant={activeTab === 'github' && !activeSessionId ? 'solid' : 'ghost'}
              color="iris"
              style={{ justifyContent: 'flex-start', cursor: 'pointer' }}
              onClick={() => {
                setActiveTab('github');
                hideTerminals();
              }}
            >
              <GitHubLogoIcon width={16} height={16} style={{ marginRight: 8 }} />
              GitHub Sync
            </Button>

            <Button
              variant={activeTab === 'updates' && !activeSessionId ? 'solid' : 'ghost'}
              color={updateInfo?.hasUpdate ? 'cyan' : 'iris'}
              style={{ justifyContent: 'flex-start', cursor: 'pointer' }}
              onClick={() => {
                setActiveTab('updates');
                hideTerminals();
              }}
            >
              <RefreshCw size={16} style={{ marginRight: 8 }} />
              Actualizaciones
              {updateInfo?.hasUpdate && (
                <Badge size="1" color="cyan" style={{ marginLeft: 'auto' }}>
                  Nuevo
                </Badge>
              )}
            </Button>

            <Button
              variant={activeTab === 'mcp' && !activeSessionId ? 'solid' : 'ghost'}
              color={mcpStatus?.enabled ? 'green' : 'iris'}
              style={{ justifyContent: 'flex-start', cursor: 'pointer' }}
              onClick={() => {
                setActiveTab('mcp');
                hideTerminals();
              }}
            >
              <Bot size={16} style={{ marginRight: 8 }} />
              MCP IA
              {mcpStatus?.enabled && (
                <Badge size="1" color="green" style={{ marginLeft: 'auto' }}>
                  Activo
                </Badge>
              )}
            </Button>

            <Button
              variant="soft"
              color="blue"
              style={{ justifyContent: 'flex-start', cursor: 'pointer', marginTop: 4 }}
              onClick={handleOpenLocalTerminal}
              title="Atajo: Ctrl+T"
            >
              <Terminal size={16} style={{ marginRight: 8 }} />
              Nueva Terminal Local
            </Button>
          </Flex>
        </Box>

        <Separator size="4" my="1" />

        {/* Lista de Sesiones Activas en Sidebar */}
        <Flex direction="column" style={{ flex: 1, minHeight: 0 }} px="2">
          <Box px="2" mb="1">
            <Text size="1" weight="bold" color="gray">
              SESIONES ACTIVAS ({sessions.length})
            </Text>
          </Box>
          <ScrollArea style={{ flex: 1 }}>
            <Flex direction="column" gap="1">
              {sessions.map((s) => (
                <Card
                  key={s.sessionId}
                  size="1"
                  style={{
                    cursor: 'pointer',
                    background: activeSessionId === s.sessionId ? 'var(--iris-4)' : 'transparent',
                    borderColor: activeSessionId === s.sessionId ? 'var(--iris-7)' : 'var(--gray-4)'
                  }}
                  onClick={() => activateSession(s.sessionId)}
                >
                  <Flex justify="between" align="center">
                    <Flex align="center" gap="2" style={{ minWidth: 0, overflow: 'hidden' }}>
                      <Terminal size={14} color={s.isLocal ? 'var(--blue-9)' : 'var(--iris-10)'} />
                      <Text size="2" weight="medium" truncate>
                        {s.name}
                      </Text>
                    </Flex>
                    <IconButton
                      size="1"
                      variant="ghost"
                      color="gray"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCloseSession(s.sessionId);
                      }}
                      title="Cerrar sesión"
                    >
                      <Trash2 size={12} />
                    </IconButton>
                  </Flex>
                </Card>
              ))}
              {sessions.length === 0 && (
                <Box px="2" py="1">
                  <Text size="1" color="gray">
                    Ninguna sesión activa
                  </Text>
                </Box>
              )}
            </Flex>
          </ScrollArea>
        </Flex>

        {/* Barra inferior de estado y sincronización */}
        <Box p="3" style={{ borderTop: '1px solid var(--gray-4)', background: 'var(--gray-3)' }}>
          <Flex direction="column" gap="1">
            <Flex align="center" justify="between">
              <Text size="1" color="gray" weight="medium">
                Bóveda Cifrada
              </Text>
              <Badge color="green" size="1">
                Argon2id + AES
              </Badge>
            </Flex>
            <Text size="1" color="gray" truncate title={currentPath}>
              {currentPath ? currentPath.split(/[\\/]/).pop() : 'relly_servers.vault'}
            </Text>
            <Flex gap="1" mt="2">
              <Button size="1" variant="soft" color="gray" style={{ flex: 1 }} onClick={handleExportVault}>
                <Download size={13} style={{ marginRight: 4 }} /> Exportar
              </Button>
              <Button
                size="1"
                variant={activeTab === 'github' && !activeSessionId ? 'solid' : 'soft'}
                color="iris"
                style={{ flex: 1 }}
                onClick={() => {
                  setActiveTab('github');
                  hideTerminals();
                }}
              >
                <GitHubLogoIcon width={13} height={13} style={{ marginRight: 4 }} /> GitHub
              </Button>
            </Flex>
          </Flex>
        </Box>
      </Flex>

      {/* Área de Contenido Principal */}
      <Flex direction="column" style={{ flex: 1, minWidth: 0, height: '100%' }}>
        {showMigrationBanner && (
          <Flex
            align="center"
            justify="between"
            px="4"
            py="2"
            style={{
              background: 'linear-gradient(90deg, #102d62, #087bff)',
              color: 'white'
            }}
          >
            <Flex align="center" gap="2">
              <Shield size={16} />
              <Text size="2" weight="medium">
                Esta bóveda utiliza el formato V1 (PBKDF2). ¿Deseas migrarla ahora al formato V2 (Argon2id + DEK)?
              </Text>
            </Flex>
            <Flex gap="2">
              <Button size="1" variant="solid" color="cyan" onClick={handleMigrateToV2}>
                Migrar a V2 Ahora
              </Button>
              <Button size="1" variant="ghost" color="gray" onClick={() => setShowMigrationBanner(false)}>
                Recordar más tarde
              </Button>
            </Flex>
          </Flex>
        )}

        {/* Banner de Actualización Disponible (Integrado en UI, sin modal) */}
        {updateInfo?.hasUpdate && !dismissedUpdateBanner && (
          <Flex
            align="center"
            justify="between"
            px="4"
            py="2"
            style={{
              background: 'linear-gradient(90deg, #091b3a, #102d62)',
              borderBottom: '1px solid rgba(33, 212, 245, 0.3)',
              color: 'white'
            }}
          >
            <Flex align="center" gap="2">
              <Sparkles size={16} color="#21d4f5" />
              <Text size="2" weight="medium">
                ⚡ ¡Nueva versión disponible: <strong style={{ color: '#21d4f5' }}>{updateInfo.latestRelease?.tagName}</strong>! ¿Deseas verificar los hashes SHA-256 y actualizar?
              </Text>
            </Flex>
            <Flex gap="2" align="center">
              <Button
                size="1"
                variant="solid"
                color="cyan"
                onClick={() => {
                  setActiveTab('updates');
                  hideTerminals();
                }}
                style={{ cursor: 'pointer' }}
              >
                Revisar y Actualizar
              </Button>
              <Button
                size="1"
                variant="ghost"
                color="gray"
                onClick={() => setDismissedUpdateBanner(true)}
                style={{ cursor: 'pointer' }}
              >
                Descartar
              </Button>
            </Flex>
          </Flex>
        )}

        {/* Barra Superior Horizontal de Pestañas */}
        <Flex
          align="center"
          style={{
            background: 'var(--gray-3)',
            borderBottom: '1px solid var(--gray-5)',
            overflowX: 'auto',
            minHeight: 40,
            paddingLeft: 8,
            paddingRight: 8,
            gap: 4
          }}
        >
          {/* Botón rápido para volver al panel de servidores/claves */}
          <Button
            size="1"
            variant={!activeSessionId ? 'solid' : 'ghost'}
            color={!activeSessionId ? 'iris' : 'gray'}
            onClick={hideTerminals}
            style={{ borderRadius: '6px 6px 0 0', cursor: 'pointer' }}
          >
            <LayoutGrid size={13} style={{ marginRight: 4 }} /> Panel de Servidores
          </Button>

          {sessions.map((s) => {
            const isActive = activeSessionId === s.sessionId;
            return (
              <Flex
                key={s.sessionId}
                draggable
                onDragStart={(event) => {
                  draggedSessionId.current = s.sessionId;
                  event.dataTransfer.setData('application/x-rellyssh-tab', s.sessionId);
                  event.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={finishTabDrag}
                onDragOver={(event) => {
                  if (!draggedSessionId.current || draggedSessionId.current === s.sessionId) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  setDropPreview({ target: s.sessionId, edge: 'tab' });
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropPreview(null);
                }}
                onDrop={(event) => handleTabDrop(event, s.sessionId)}
                title="Arrastrá la pestaña sobre una terminal para dividir la vista"
                align="center"
                gap="2"
                px="3"
                py="1"
                style={{
                  cursor: 'grab',
                  outline: dropPreview?.target === s.sessionId && dropPreview.edge === 'tab'
                    ? '1px solid var(--iris-9)' : undefined,
                  borderRadius: '6px 6px 0 0',
                  background: isActive ? '#0d1117' : 'var(--gray-4)',
                  borderBottom: isActive ? '2px solid var(--iris-9)' : '2px solid transparent',
                  color: isActive ? 'white' : 'var(--gray-11)',
                  transition: 'all 0.15s ease',
                  maxWidth: 220
                }}
                onClick={() => activateSession(s.sessionId)}
              >
                {s.isLocal ? (
                  <Terminal size={14} color="var(--blue-9)" />
                ) : (
                  <Server size={14} color="var(--iris-9)" />
                )}
                <Text size="2" weight={isActive ? 'bold' : 'regular'} truncate style={{ maxWidth: 140 }}>
                  {s.name}
                </Text>
                <IconButton
                  size="1"
                  variant="ghost"
                  color="gray"
                  style={{ width: 18, height: 18, borderRadius: 9 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseSession(s.sessionId);
                  }}
                  title="Cerrar pestaña (Ctrl+W)"
                >
                  <X size={12} />
                </IconButton>
              </Flex>
            );
          })}

          {/* Menú '+' para abrir pestañas rápidas */}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              <IconButton size="1" variant="soft" color="gray" title="Abrir nueva pestaña (Ctrl+T)">
                <Plus size={14} />
              </IconButton>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content>
              <DropdownMenu.Item onClick={handleOpenLocalTerminal}>
                <Terminal size={14} style={{ marginRight: 6 }} /> Terminal Local (Ctrl+T)
              </DropdownMenu.Item>
              {vault.servers.length > 0 && <DropdownMenu.Separator />}
              {vault.servers.map((srv) => (
                <DropdownMenu.Item key={srv.id} onClick={() => handleConnect(srv)}>
                  <Server size={14} style={{ marginRight: 6 }} /> Conectar a {srv.name}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Root>

          {/* Botón de alternancia de vista Mosaico / Pestaña única */}
          {sessions.length >= 2 && (
            <Button
              size="1"
              variant={isGridMode ? 'solid' : 'ghost'}
              color={isGridMode ? 'iris' : 'gray'}
              onClick={handleToggleLayoutMode}
              title="Alternar entre vista en mosaico y pestaña individual (Ctrl+Shift+G)"
              style={{ borderRadius: '6px 6px 0 0', cursor: 'pointer', gap: 4 }}
            >
              {isGridMode ? <LayoutGrid size={13} /> : <Columns size={13} />}
              <span>{isGridMode ? 'Mosaico' : 'Dividir'}</span>
            </Button>
          )}

          {sessions.length >= 2 && (
            <Button
              size="1"
              variant={isBroadcasting ? 'solid' : 'soft'}
              color={isBroadcasting ? 'amber' : 'gray'}
              disabled={!canBroadcast}
              aria-pressed={isBroadcasting}
              onClick={handleToggleBroadcast}
              title={canBroadcast ? 'Replicar escritura entre terminales visibles (Ctrl+B)' : 'Requiere dos terminales incluidas en el mosaico'}
              style={{ marginLeft: 'auto', gap: 6 }}
            >
              <Radio size={13} />
              Broadcast{isBroadcasting ? ` · ${eligibleTiles.length} en vivo` : ''}
            </Button>
          )}

          {mcpStatus?.enabled && (
            <Badge
              size="1"
              color={mcpStatus.readOnly ? 'blue' : 'green'}
              variant="soft"
              style={{ marginLeft: sessions.length >= 2 ? 4 : 'auto', cursor: 'pointer' }}
              onClick={() => {
                setActiveTab('mcp');
                hideTerminals();
              }}
            >
              <Bot size={12} /> MCP IA {mcpStatus.readOnly ? '(Lectura)' : '(Activo)'}
            </Badge>
          )}
        </Flex>

        <Box
          ref={terminalAreaRef}
          style={{
            flex: 1,
            minHeight: 0,
            width: '100%',
            position: 'relative',
            overflow: 'hidden',
            background: isGridMode ? '#0a0d12' : '#0d1117',
            display: activeSessionId ? 'flex' : 'none'
          }}
        >
          {sessions.map((session) => {
            const { sessionId, server, isLocal } = session;
            const bounds = isGridMode ? tileBounds.get(sessionId) : undefined;
            const isVisible = isGridMode ? !!bounds : activeSessionId === sessionId;
            const edge = dropPreview?.target === sessionId ? dropPreview.edge : undefined;
            const isIncluded = !excludedBroadcastIds.includes(sessionId);

            return (
              <Box
                key={sessionId}
                data-active-terminal={activeSessionId === sessionId ? true : undefined}
                onDragOver={(event) => {
                  if (!draggedSessionId.current || draggedSessionId.current === sessionId) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  const nextEdge = getSplitEdge(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY);
                  setDropPreview((previous) => previous?.target === sessionId && previous.edge === nextEdge
                    ? previous : { target: sessionId, edge: nextEdge });
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropPreview(null);
                }}
                onDrop={(event) => handleTileDrop(event, sessionId)}
                style={{
                  display: isVisible ? 'flex' : 'none',
                  minHeight: 0,
                  minWidth: 0,
                  ...(bounds ? {
                    position: 'absolute',
                    left: `calc(${bounds.x}% + 4px)`,
                    top: `calc(${bounds.y}% + 4px)`,
                    width: `calc(${bounds.width}% - 8px)`,
                    height: `calc(${bounds.height}% - 8px)`
                  } : { position: 'relative', flex: 1 })
                }}
              >
                <TerminalTab
                  sessionId={sessionId}
                  server={server}
                  sshKey={server?.keyId ? vault.keys.find((key) => key.id === server.keyId) : undefined}
                  isLocal={isLocal}
                  isActive={activeSessionId === sessionId}
                  isGridMode={isGridMode}
                  isBroadcastTarget={isIncluded}
                  isLiveBroadcast={isBroadcasting && isIncluded}
                  onToggleBroadcast={isGridMode && isVisible ? () => handleToggleBroadcastSession(sessionId) : undefined}
                  onMaximize={() => {
                    setBroadcastEnabled(false);
                    setMosaic(null);
                    setActiveSessionId(sessionId);
                  }}
                  onFocus={() => activateSession(sessionId)}
                  onClose={() => handleCloseSession(sessionId)}
                  onUserInput={(data) => handleTerminalUserInput(sessionId, data)}
                />
                {edge && edge !== 'tab' && (
                  <Box
                    aria-hidden
                    style={{
                      position: 'absolute',
                      inset: 0,
                      pointerEvents: 'none',
                      background: 'var(--iris-a5)',
                      border: '2px solid var(--iris-9)',
                      clipPath: {
                        left: 'inset(0 50% 0 0)',
                        right: 'inset(0 0 0 50%)',
                        top: 'inset(0 0 50% 0)',
                        bottom: 'inset(50% 0 0 0)'
                      }[edge]
                    }}
                  />
                )}
              </Box>
            );
          })}
        </Box>

        {/* VISTA DE SERVIDORES */}
        {!activeSessionId && activeTab === 'servers' && (
          <Flex direction="column" style={{ flex: 1, minHeight: 0 }}>
            {/* Header de Servidores */}
            <Flex align="center" justify="between" px="5" py="4" style={{ borderBottom: '1px solid var(--gray-4)' }}>
              <Flex direction="column">
                <Heading size="5">Servidores SSH</Heading>
                <Text size="2" color="gray">
                  Administra tus servidores remotos con máxima seguridad y conexión instantánea
                </Text>
              </Flex>
              <Flex gap="2">
                <Button
                  size="2"
                  variant="solid"
                  onClick={() => {
                    setEditingServer(null);
                    setIsServerModalOpen(true);
                  }}
                  title="Atajo: Ctrl+N"
                >
                  <Plus size={16} style={{ marginRight: 4 }} /> Nuevo Servidor
                </Button>
              </Flex>
            </Flex>

            {/* Barra de Búsqueda y Filtros Rápidos */}
            <Flex direction="column" px="5" py="3" gap="2" style={{ borderBottom: '1px solid var(--gray-4)', background: 'var(--gray-2)' }}>
              <Flex gap="3" align="center">
                <Box style={{ flex: 1, maxWidth: 420 }}>
                  <TextField.Root
                    ref={searchInputRef}
                    placeholder="Buscar por nombre, host, usuario o puerto... (Ctrl+K)"
                    value={serverSearch}
                    onChange={(e) => setServerSearch(e.target.value)}
                    size="2"
                  >
                    <TextField.Slot>
                      <Search size={14} color="var(--gray-9)" />
                    </TextField.Slot>
                    {serverSearch && (
                      <TextField.Slot>
                        <IconButton size="1" variant="ghost" color="gray" onClick={() => setServerSearch('')}>
                          <X size={12} />
                        </IconButton>
                      </TextField.Slot>
                    )}
                  </TextField.Root>
                </Box>
                <Text size="1" color="gray">
                  {filteredServers.length} de {vault.servers.length} servidores
                </Text>
              </Flex>

              {/* Píldoras de Filtro por Grupo */}
              {availableGroups.length > 0 && (
                <Flex gap="1" wrap="wrap" align="center">
                  <Button
                    size="1"
                    variant={selectedGroup === 'ALL' ? 'solid' : 'soft'}
                    color={selectedGroup === 'ALL' ? 'iris' : 'gray'}
                    onClick={() => setSelectedGroup('ALL')}
                    style={{ cursor: 'pointer', borderRadius: 14 }}
                  >
                    Todos ({vault.servers.length})
                  </Button>
                  {availableGroups.map((grp) => {
                    const count = vault.servers.filter((s) => (s.group || 'General') === grp).length;
                    const isSelected = selectedGroup === grp;
                    return (
                      <Button
                        key={grp}
                        size="1"
                        variant={isSelected ? 'solid' : 'soft'}
                        color={isSelected ? 'cyan' : 'gray'}
                        onClick={() => setSelectedGroup(grp)}
                        style={{ cursor: 'pointer', borderRadius: 14 }}
                      >
                        {grp} ({count})
                      </Button>
                    );
                  })}
                </Flex>
              )}
            </Flex>

            {/* Cuadrícula de Servidores */}
            <ScrollArea style={{ flex: 1, padding: 24 }}>
              {Object.keys(serverGroups).length === 0 ? (
                <Flex direction="column" align="center" justify="center" style={{ height: 320 }} gap="3">
                  <Server size={48} color="var(--gray-8)" />
                  <Heading size="3" color="gray">
                    {serverSearch || selectedGroup !== 'ALL'
                      ? 'No se encontraron servidores coincidentes'
                      : 'No tienes servidores registrados'}
                  </Heading>
                  <Text size="2" color="gray">
                    {serverSearch || selectedGroup !== 'ALL'
                      ? 'Intenta restablecer los filtros de búsqueda.'
                      : 'Agrega tu primer servidor SSH haciendo clic en "Nuevo Servidor".'}
                  </Text>
                  {serverSearch || selectedGroup !== 'ALL' ? (
                    <Button
                      variant="outline"
                      onClick={() => {
                        setServerSearch('');
                        setSelectedGroup('ALL');
                      }}
                    >
                      Limpiar Filtros
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      onClick={() => {
                        setEditingServer(null);
                        setIsServerModalOpen(true);
                      }}
                    >
                      <Plus size={14} style={{ marginRight: 4 }} /> Agregar Servidor
                    </Button>
                  )}
                </Flex>
              ) : (
                Object.entries(serverGroups).map(([groupName, groupServers]) => (
                  <Box key={groupName} mb="6">
                    <Flex align="center" gap="2" mb="3">
                      <Layers size={16} color="var(--iris-9)" />
                      <Heading size="3" weight="bold">
                        {groupName}
                      </Heading>
                      <Badge size="1" color="gray">
                        {groupServers.length}
                      </Badge>
                    </Flex>

                    <Flex wrap="wrap" gap="3">
                      {groupServers.map((s) => {
                        const keyObj = s.keyId ? vault.keys.find((k) => k.id === s.keyId) : undefined;
                        return (
                          <Card
                            key={s.id}
                            size="2"
                            style={{
                              width: 320,
                              border: '1px solid var(--gray-5)',
                              transition: 'transform 0.15s ease, box-shadow 0.15s ease',
                              cursor: 'pointer'
                            }}
                            onDoubleClick={() => handleConnect(s)}
                          >
                            <Flex direction="column" gap="3">
                              {/* Header de la tarjeta */}
                              <Flex justify="between" align="start">
                                <Box style={{ minWidth: 0, flex: 1, paddingRight: 8 }}>
                                  <Heading size="3" truncate title={s.name}>
                                    {s.name}
                                  </Heading>
                                  <Text size="1" color="gray" truncate title={`${s.username}@${s.host}:${s.port}`}>
                                    {s.username}@{s.host}
                                  </Text>
                                </Box>

                                <Flex align="center" gap="1">
                                  <Tooltip content="Copiar comando SSH">
                                    <IconButton
                                      size="1"
                                      variant="ghost"
                                      color="gray"
                                      onClick={(e) => handleCopySSHCommand(s, e)}
                                    >
                                      <Copy size={13} />
                                    </IconButton>
                                  </Tooltip>

                                  <DropdownMenu.Root>
                                    <DropdownMenu.Trigger>
                                      <IconButton size="1" variant="ghost" color="gray">
                                        <MoreVertical size={16} />
                                      </IconButton>
                                    </DropdownMenu.Trigger>
                                    <DropdownMenu.Content>
                                      <DropdownMenu.Item
                                        onClick={() => {
                                          setEditingServer(s);
                                          setIsServerModalOpen(true);
                                        }}
                                      >
                                        <Edit2 size={14} style={{ marginRight: 6 }} /> Editar
                                      </DropdownMenu.Item>
                                      <DropdownMenu.Item onClick={() => handleDuplicateServer(s)}>
                                        <Copy size={14} style={{ marginRight: 6 }} /> Duplicar
                                      </DropdownMenu.Item>
                                      <DropdownMenu.Item onClick={(e) => handleCopySSHCommand(s, e as any)}>
                                        <Terminal size={14} style={{ marginRight: 6 }} /> Copiar Comando SSH
                                      </DropdownMenu.Item>
                                      <DropdownMenu.Separator />
                                      <DropdownMenu.Item color="red" onClick={() => handleDeleteServer(s.id)}>
                                        <Trash2 size={14} style={{ marginRight: 6 }} /> Eliminar
                                      </DropdownMenu.Item>
                                    </DropdownMenu.Content>
                                  </DropdownMenu.Root>
                                </Flex>
                              </Flex>

                              {/* Badges de Detalles */}
                              <Flex align="center" gap="2" wrap="wrap">
                                <Badge color={s.port === 22 ? 'gray' : 'cyan'} size="1">
                                  Puerto {s.port}
                                </Badge>

                                <Badge color={s.authType === 'key' ? 'iris' : 'amber'} size="1">
                                  {s.authType === 'key'
                                    ? `Llave: ${keyObj?.name || 'Asignada'}`
                                    : 'Contraseña'}
                                </Badge>
                              </Flex>

                              {/* Botón Principal de Conexión */}
                              <Button
                                variant="solid"
                                color="iris"
                                size="2"
                                onClick={() => handleConnect(s)}
                                style={{ cursor: 'pointer' }}
                              >
                                <Terminal size={15} style={{ marginRight: 6 }} /> Conectar SSH
                              </Button>
                            </Flex>
                          </Card>
                        );
                      })}
                    </Flex>
                  </Box>
                ))
              )}
            </ScrollArea>
          </Flex>
        )}

        {/* VISTA DE CLAVES SSH */}
        {!activeSessionId && activeTab === 'keys' && (
          <Flex direction="column" style={{ flex: 1, minHeight: 0 }}>
            <Flex align="center" justify="between" px="5" py="4" style={{ borderBottom: '1px solid var(--gray-4)' }}>
              <Flex direction="column">
                <Heading size="5">Claves SSH de la Bóveda</Heading>
                <Text size="2" color="gray">
                  Llaves privadas y públicas almacenadas con cifrado fuerte de memoria
                </Text>
              </Flex>
              <Button size="2" variant="solid" onClick={() => setIsKeyModalOpen(true)}>
                <Plus size={16} style={{ marginRight: 4 }} /> Nueva Clave
              </Button>
            </Flex>

            <ScrollArea style={{ flex: 1, padding: 24 }}>
              {vault.keys.length === 0 ? (
                <Flex direction="column" align="center" justify="center" style={{ height: 320 }} gap="3">
                  <KeyRound size={48} color="var(--gray-8)" />
                  <Heading size="3" color="gray">
                    No tienes claves SSH guardadas
                  </Heading>
                  <Text size="2" color="gray">
                    Almacena llaves RSA o Ed25519 para asignarlas fácilmente a tus servidores sin tipear contraseñas.
                  </Text>
                  <Button variant="outline" onClick={() => setIsKeyModalOpen(true)}>
                    <Plus size={14} style={{ marginRight: 4 }} /> Agregar Clave
                  </Button>
                </Flex>
              ) : (
                <Flex wrap="wrap" gap="3">
                  {vault.keys.map((k) => (
                    <Card key={k.id} size="2" style={{ width: 340, border: '1px solid var(--gray-5)' }}>
                      <Flex direction="column" gap="2">
                        <Flex justify="between" align="start">
                          <Flex align="center" gap="2">
                            <KeyRound size={18} color="var(--iris-9)" />
                            <Heading size="3">{k.name}</Heading>
                          </Flex>
                          <IconButton size="1" variant="ghost" color="ruby" onClick={() => handleDeleteKey(k.id)} title="Eliminar llave">
                            <Trash2 size={15} />
                          </IconButton>
                        </Flex>

                        <Text size="1" color="gray">
                          Creado: {new Date(k.createdAt).toLocaleDateString()}
                        </Text>

                        {k.publicKey && (
                          <Flex align="center" gap="2" mt="1">
                            <Badge color="green" size="1">
                              Clave Pública disponible
                            </Badge>
                            <Button
                              size="1"
                              variant="ghost"
                              color="gray"
                              onClick={() => {
                                navigator.clipboard.writeText(k.publicKey || '');
                                showToast('Clave pública copiada al portapapeles.');
                              }}
                            >
                              <Copy size={12} style={{ marginRight: 4 }} /> Copiar
                            </Button>
                          </Flex>
                        )}
                      </Flex>
                    </Card>
                  ))}
                </Flex>
              )}
            </ScrollArea>
          </Flex>
        )}

        {/* VISTA DE SINCRONIZACIÓN CON GITHUB (INTEGRADA, SIN MODALES) */}
        {!activeSessionId && activeTab === 'github' && (
          <GitHubSyncPanel
            onVaultUpdated={(data) => setVault(data)}
            showToast={showToast}
            onBackToServers={() => setActiveTab('servers')}
          />
        )}

        {/* VISTA DE REVISOR DE ACTUALIZACIONES Y HASHES (INTEGRADA, SIN MODALES) */}
        {!activeSessionId && activeTab === 'updates' && (
          <UpdatePanel
            showToast={showToast}
            onBackToServers={() => setActiveTab('servers')}
            initialResult={updateInfo}
            onCheckCompleted={(res) => setUpdateInfo(res)}
          />
        )}

        {/* VISTA DE SERVIDOR MCP PARA IA (INTEGRADA, SIN MODALES) */}
        {!activeSessionId && activeTab === 'mcp' && (
          <MCPPanel
            status={mcpStatus}
            servers={vault.servers}
            onUpdateConfig={handleUpdateMCPConfig}
          />
        )}
      </Flex>

      {/* Modales */}
      <ServerModal
        open={isServerModalOpen}
        onOpenChange={setIsServerModalOpen}
        keys={vault.keys}
        onSave={handleSaveServer}
        initialServer={editingServer}
      />

      <KeyModal
        open={isKeyModalOpen}
        onOpenChange={setIsKeyModalOpen}
        onSave={handleSaveKey}
      />
    </Flex>
  );
}
