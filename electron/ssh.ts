import { Client, type ClientChannel, type ConnectConfig } from 'ssh2';
import type { BrowserWindow } from 'electron';
import type { SSHServer, SSHKey, SSHConnectResult, SSHHostKeyCheck } from '../src/types';
import { sshHostFingerprint, sshHostKeyType, type SSHHostTrust } from './sshHostTrust';
import { checkOpenSSHHostKey } from './openSSHHostTrust';

interface ActiveSession {
  client: Client;
  stream?: ClientChannel;
}

interface PendingHostKey {
  host: string;
  port: number;
  publicKey: Buffer;
  details: SSHHostKeyCheck;
}

export function setupSSHHandlers(win: BrowserWindow, trust: SSHHostTrust, checkKnownHosts = checkOpenSSHHostKey) {
  const sessions = new Map<string, ActiveSession>();
  const pending = new Map<string, PendingHostKey>();

  return {
    async connect(
      sessionId: string,
      server: SSHServer,
      key?: SSHKey,
      termCols = 80,
      termRows = 24
    ): Promise<SSHConnectResult> {
      pending.delete(sessionId);
      return new Promise((resolve) => {
        const conn = new Client();
        const previous = sessions.get(sessionId);
        const session: ActiveSession = { client: conn };
        sessions.set(sessionId, session);
        previous?.client.end();
        const isCurrent = () => sessions.get(sessionId) === session;
        const removeSession = () => {
          if (isCurrent()) sessions.delete(sessionId);
        };
        try {
          const port = server.port || 22;
          let keyExchange: string | undefined;
          let verificationError: string | undefined;
          conn.on('handshake', (algorithms) => { keyExchange = algorithms.kex; });

          conn.on('ready', () => {
            conn.shell({ term: 'xterm-256color', cols: termCols, rows: termRows }, (err, stream) => {
              if (!isCurrent()) return;
              if (err) {
                conn.end();
                removeSession();
                return resolve({ success: false, error: err.message });
              }

              session.stream = stream;

              stream.on('data', (data: Buffer) => {
                if (isCurrent() && !win.isDestroyed()) {
                  win.webContents.send(`ssh:data:${sessionId}`, data.toString('utf-8'));
                }
              });

              stream.stderr.on('data', (data: Buffer) => {
                if (isCurrent() && !win.isDestroyed()) {
                  win.webContents.send(`ssh:data:${sessionId}`, data.toString('utf-8'));
                }
              });

              stream.on('close', () => {
                if (isCurrent() && !win.isDestroyed()) {
                  win.webContents.send(`ssh:close:${sessionId}`);
                }
                conn.end();
                removeSession();
              });

              resolve({ success: true, keyExchange });
            });
          });

          conn.on('error', (err) => {
            const hostKey = isCurrent() ? pending.get(sessionId)?.details : undefined;
            const error = verificationError || err.message;
            if (isCurrent() && session.stream && !win.isDestroyed()) {
              win.webContents.send(`ssh:error:${sessionId}`, error);
            }
            removeSession();
            resolve({ success: false, error, hostKey });
          });
          conn.on('close', () => {
            removeSession();
            resolve({ success: false, error: 'El servidor cerró la conexión SSH.' });
          });

          const config: ConnectConfig = {
            host: server.host,
            port,
            username: server.username,
            readyTimeout: 20000,
            keepaliveInterval: 10000,
            hostVerifier: (key: Buffer, verify: (accepted: boolean) => void) => {
              const presented = sshHostFingerprint(key);
              Promise.all([trust.get(server.host, port), checkKnownHosts(server.host, port, key)]).then(([previous, knownHost]) => {
                if (!isCurrent()) return verify(false);
                if (knownHost === 'revoked') {
                  verificationError = 'OpenSSH marcó como revocada la clave de este servidor.';
                  return verify(false);
                }
                if (previous ? previous === presented : knownHost === 'trusted') return verify(true);
                const changed = !!previous || knownHost === 'changed';
                verificationError = changed ? 'Cambió la huella del servidor SSH.' : 'El servidor SSH todavía no está verificado.';
                // A rekey of a live connection must fail closed as well.
                if (!session.stream) {
                  pending.set(sessionId, {
                    host: server.host, port, publicKey: Buffer.from(key),
                    details: { presented, previous, keyType: sshHostKeyType(key), changed, canTrustOnFirstUse: !previous && knownHost === 'unknown' }
                  });
                }
                verify(false);
              }, (error: unknown) => {
                verificationError = error instanceof Error ? error.message : 'No se pudo leer la huella del servidor SSH.';
                verify(false);
              });
            }
          };

          if (server.authType === 'password') {
            config.password = server.password;
          } else if (server.authType === 'key' && key) {
            config.privateKey = key.privateKey;
            if (key.passphrase) {
              config.passphrase = key.passphrase;
            }
          }

          conn.connect(config);
        } catch (error) {
          removeSession();
          resolve({ success: false, error: error instanceof Error ? error.message : 'Error de conexión SSH.' });
        }
      });
    },

    async verifyHostKey(sessionId: string, decision: { fingerprint: string } | { firstUse: true }) {
      const request = pending.get(sessionId);
      if (!request) return { success: false, error: 'Reabrí la conexión para volver a comprobar la huella SSH.' };
      const { previous, presented, canTrustOnFirstUse } = request.details;
      const firstUse = 'firstUse' in decision;
      if (firstUse) {
        if (!canTrustOnFirstUse) {
          return { success: false, error: 'Esta clave necesita una verificación independiente.' };
        }
      } else if (typeof decision.fingerprint !== 'string' || decision.fingerprint.trim() !== presented) {
        return { success: false, error: 'La huella ingresada no coincide con la del servidor.' };
      }

      try {
        const knownHost = await checkKnownHosts(request.host, request.port, request.publicKey);
        if (knownHost === 'revoked' || (firstUse && knownHost !== 'unknown' && knownHost !== 'trusted')) {
          return { success: false, error: 'Cambió la información de confianza. Reabrí la conexión SSH.' };
        }
        if (pending.get(sessionId) !== request) {
          return { success: false, error: 'La conexión SSH cambió durante la verificación.' };
        }
        await trust.save(request.host, request.port, previous, presented);
        if (pending.get(sessionId) === request) pending.delete(sessionId);
        return { success: true };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'No se pudo guardar la huella SSH.' };
      }
    },

    sendData(sessionId: string, data: string) {
      const session = sessions.get(sessionId);
      if (session && session.stream) {
        session.stream.write(data);
      }
    },

    resize(sessionId: string, cols: number, rows: number) {
      const session = sessions.get(sessionId);
      if (session && session.stream) {
        session.stream.setWindow(rows, cols, 0, 0);
      }
    },

    disconnect(sessionId: string) {
      pending.delete(sessionId);
      const session = sessions.get(sessionId);
      if (session) {
        try {
          if (session.stream) session.stream.end();
          session.client.end();
        } catch (_) {}
        sessions.delete(sessionId);
      }
    }
  };
}
