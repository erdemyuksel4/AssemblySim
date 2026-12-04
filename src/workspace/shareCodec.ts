import type { CpuArch, AsmSyntax, MemoryMode } from '../cpu/isaSpec.js';
import type { WorkspaceProject } from './types.js';

export interface SharedProjectFile {
  n: string;
  c: string;
}

export interface SharedProjectPayload {
  v: 1;
  n: string;
  e?: number;
  a?: number;
  arch?: CpuArch;
  syn?: AsmSyntax;
  mem?: MemoryMode;
  f: SharedProjectFile[];
}

const SHARE_HASH_PREFIX = '#share=';

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function runStreamTransform(
  input: Uint8Array,
  stream: CompressionStream | DecompressionStream
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  const writePromise = (async () => {
    await writer.write(input as unknown as BufferSource);
    await writer.close();
  })();

  const readPromise = (async () => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }

    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  })();

  const [, out] = await Promise.all([writePromise, readPromise]);
  return out;
}

export function buildSharedPayload(project: WorkspaceProject): SharedProjectPayload {
  const files = project.files.map(file => ({
    n: file.name,
    c: file.code,
  }));

  const entryIndex = Math.max(
    0,
    project.files.findIndex(file => file.id === project.entryFileId || file.isEntry)
  );
  const activeIndex = Math.max(
    0,
    project.files.findIndex(file => file.id === project.activeFileId)
  );

  const payload: SharedProjectPayload = {
    v: 1,
    n: project.name,
    f: files,
  };

  if (entryIndex > 0) payload.e = entryIndex;
  if (activeIndex > 0) payload.a = activeIndex;
  if (project.cpuArch) payload.arch = project.cpuArch;
  if (project.asmSyntax) payload.syn = project.asmSyntax;
  if (project.memoryMode) payload.mem = project.memoryMode;

  return payload;
}

export async function encodeProjectToShareHash(project: WorkspaceProject): Promise<string> {
  const payload = buildSharedPayload(project);
  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));

  if (typeof CompressionStream !== 'undefined') {
    const compressed = await runStreamTransform(jsonBytes, new CompressionStream('deflate-raw'));
    return `${SHARE_HASH_PREFIX}z:${toBase64Url(compressed)}`;
  }

  return `${SHARE_HASH_PREFIX}u:${toBase64Url(jsonBytes)}`;
}

/** Sıkıştırmasız (#share=u:) paylaşım hash'i; senkron, build sırasında statik sayfalar için kullanılır. */
export function encodePayloadToPlainShareHash(payload: SharedProjectPayload): string {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  return `${SHARE_HASH_PREFIX}u:${toBase64Url(jsonBytes)}`;
}

export function buildShareUrl(currentHref: string, shareHash: string): string {
  const hashIndex = currentHref.indexOf('#');
  const base = hashIndex === -1 ? currentHref : currentHref.slice(0, hashIndex);
  return `${base}${shareHash}`;
}

export function extractShareToken(hashOrUrl: string): string | null {
  const idx = hashOrUrl.indexOf(SHARE_HASH_PREFIX);
  if (idx === -1) return null;
  const token = hashOrUrl.slice(idx + SHARE_HASH_PREFIX.length).trim();
  return token.length > 0 ? token : null;
}

export async function decodeShareHash(hashOrUrl: string): Promise<SharedProjectPayload | null> {
  const token = extractShareToken(hashOrUrl);
  if (!token) return null;

  try {
    let jsonBytes: Uint8Array;
    if (token.startsWith('z:')) {
      if (typeof DecompressionStream === 'undefined') return null;
      const compressed = fromBase64Url(token.slice(2));
      jsonBytes = await runStreamTransform(compressed, new DecompressionStream('deflate-raw'));
    } else if (token.startsWith('u:')) {
      jsonBytes = fromBase64Url(token.slice(2));
    } else {
      return null;
    }

    return validateSharedPayload(JSON.parse(new TextDecoder().decode(jsonBytes)));
  } catch {
    return null;
  }
}

/** Checks untrusted shared data (from a URL hash or the share server) and normalizes it. */
export function validateSharedPayload(parsed: any): SharedProjectPayload | null {
  if (!parsed || parsed.v !== 1 || typeof parsed.n !== 'string' || !Array.isArray(parsed.f) || parsed.f.length === 0) {
    return null;
  }

  const files: SharedProjectFile[] = [];
  for (const item of parsed.f) {
    if (!item || typeof item.n !== 'string' || typeof item.c !== 'string') {
      return null;
    }
    const cleanName = item.n.trim() || `file${files.length + 1}.asm`;
    files.push({ n: cleanName, c: item.c });
  }

  return {
    v: 1,
    n: parsed.n.trim() || 'Paylaşılan Proje',
    e: typeof parsed.e === 'number' && parsed.e >= 0 && parsed.e < files.length ? parsed.e : 0,
    a: typeof parsed.a === 'number' && parsed.a >= 0 && parsed.a < files.length ? parsed.a : 0,
    arch: parsed.arch,
    syn: parsed.syn,
    mem: parsed.mem,
    f: files,
  };
}
