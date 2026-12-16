export interface SSHKey {
  id: string;
  name: string;
  privateKey: string;
  publicKey?: string;
  passphrase?: string;
  createdAt: string;
}

export interface SSHServer {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: 'password' | 'key';
  password?: string;
  keyId?: string;
  group?: string;
  tags?: string[];
  createdAt: string;
}

export interface SSHHostKeyCheck {
  presented: string;
  previous?: string;
  keyType?: string;
  changed: boolean;
  canTrustOnFirstUse: boolean;
}

export interface SSHConnectResult {
  success: boolean;
  error?: string;
  hostKey?: SSHHostKeyCheck;
  keyExchange?: string;
}

export interface VaultData {
  version: number;
  updatedAt: string;
  servers: SSHServer[];
  keys: SSHKey[];
}

export interface EncryptedPayload {
  algorithm: 'AES-256-GCM';
  iterations: number;
  salt: string; // hex
  iv: string; // hex
  authTag: string; // hex
  data: string; // hex ciphertext
}

export interface TerminalResizeOptions {
  sessionId: string;
  cols: number;
  rows: number;
}

export interface SSHSessionSummary {
  sessionId: string;
  serverId: string;
  serverName: string;
  host: string;
  port: number;
  username: string;
  connected: boolean;
}

export interface SSHExecResult {
  sessionId: string;
  serverId: string;
  serverName: string;
  host: string;
  success: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  error?: string;
}

export interface MCPAuditEvent {
  id: string;
  timestamp: string;
  tool: string;
  target: string;
  status: 'ok' | 'error' | 'blocked';
  detail?: string;
}

export interface MCPConfig {
  enabled: boolean;
  readOnly: boolean;
  allowedServerIds: string[];
}

export interface MCPStatus extends MCPConfig {
  socketPath: string;
  connectionFilePath: string;
  bridgeScriptPath: string;
  nodeExecutablePath: string;
  vaultUnlocked: boolean;
  activeSessionsCount: number;
  recentEvents: MCPAuditEvent[];
}
