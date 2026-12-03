import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { link, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const allowedRedirects = new Set([
  'https://github.com',
  'https://release-assets.githubusercontent.com',
  'https://objects.githubusercontent.com'
]);

function officialAsset(url: string, fileName: string): URL {
  const source = new URL(url);
  const segments = source.pathname.split('/');
  const validName = /^[a-z0-9][a-z0-9._ -]*\.(?:AppImage|deb|rpm|dmg|zip|exe|apk)$/i.test(fileName)
    && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])\./i.test(fileName);
  if (!validName || source.origin !== 'https://github.com' || source.username || source.password
    || source.search || source.hash || segments.length !== 7
    || source.pathname.slice(0, '/rellyssh/rellyssh/releases/download/'.length).toLowerCase() !== '/rellyssh/rellyssh/releases/download/'
    || !/^v\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(segments[5])
    || decodeURIComponent(segments[6]) !== fileName) {
    throw new Error('El enlace no corresponde a un instalador oficial de Terminal RellySSH.');
  }
  return source;
}

async function fetchAsset(url: URL, fetcher: typeof fetch, signal: AbortSignal): Promise<Response> {
  for (let redirects = 0; redirects <= 5; redirects++) {
    if (!allowedRedirects.has(url.origin) || url.username || url.password) {
      throw new Error('La descarga redirige a un origen no autorizado.');
    }
    const response = await fetcher(url, { redirect: 'manual', signal });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;

    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location) break;
    url = new URL(location, url);
  }
  throw new Error('La descarga devolvió una redirección inválida.');
}

export async function downloadVerifiedAsset(
  directory: string, url: string, fileName: string, expectedHash?: string, fetcher: typeof fetch = fetch
) {
  const expected = expectedHash?.trim().toLowerCase();
  if (!expected || !/^[a-f0-9]{64}$/.test(expected)) {
    throw new Error('El instalador no tiene un SHA-256 válido para verificar.');
  }
  const source = officialAsset(url, fileName);
  const target = path.join(directory, fileName);
  const temporary = path.join(directory, `.rellyssh-${randomUUID()}.part`);
  const signal = AbortSignal.timeout(5 * 60 * 1000);
  const response = await fetchAsset(source, fetcher, signal);
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`No se pudo descargar el instalador (HTTP ${response.status}).`);
  }

  const hash = createHash('sha256');
  let size = 0;
  const hashStream = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      size += chunk.length;
      callback(null, chunk);
    }
  });

  try {
    await pipeline(response.body, hashStream, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }), { signal });
    const actualHash = hash.digest('hex');
    if (size === 0 || actualHash !== expected) {
      throw new Error('El SHA-256 del instalador no coincide. Se descartó la descarga.');
    }

    try {
      await link(temporary, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error('Ya existe un archivo con ese nombre en Descargas. Comprobá el archivo existente o movelo.');
      }
      throw error;
    }
    return { success: true, matches: true, filePath: target, fileName, actualHash, size };
  } finally {
    await rm(temporary, { force: true });
  }
}
