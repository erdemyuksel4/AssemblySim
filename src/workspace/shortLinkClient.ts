import { buildSharedPayload, validateSharedPayload, type SharedProjectPayload } from './shareCodec.js';
import type { WorkspaceProject } from './types.js';

// Short share links (#s=<id>) are stored by the ShortLink service; the page origin must be registered for APP_ID.
export const SHARE_API = 'https://shortlink.erdemyuksel04.workers.dev/api';
export const APP_ID = 'assemblysim';

const SHORT_HASH_PATTERN = /^#s=([A-Za-z0-9_-]{4,32})$/;
const REQUEST_TIMEOUT_MS = 8000;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function withTimeout(): { signal?: AbortSignal } {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
    : {};
}

/** Returns the id from a `#s=<id>` hash, or null. */
export function extractShortShareId(hash: string): string | null {
  const match = SHORT_HASH_PATTERN.exec(hash);
  return match ? match[1] : null;
}

/** Stores the project on the share server and returns `<page>#s=<id>`. Throws on any failure. */
export async function createShortShareUrl(
  project: WorkspaceProject,
  currentHref: string,
  fetchImpl: FetchLike = fetch
): Promise<string> {
  const res = await fetchImpl(`${SHARE_API}/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appId: APP_ID, payload: buildSharedPayload(project) }),
    ...withTimeout(),
  });
  if (!res.ok) throw new Error(`share server: ${res.status}`);
  const { id } = (await res.json()) as { id?: unknown };
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{4,32}$/.test(id)) throw new Error('share server: bad id');

  const hashIndex = currentHref.indexOf('#');
  const base = hashIndex === -1 ? currentHref : currentHref.slice(0, hashIndex);
  return `${base}#s=${id}`;
}

/** Fetches and validates a shared project by id; null if missing, invalid or unreachable. */
export async function fetchShortShare(id: string, fetchImpl: FetchLike = fetch): Promise<SharedProjectPayload | null> {
  try {
    const res = await fetchImpl(`${SHARE_API}/get/${encodeURIComponent(id)}`, withTimeout());
    if (!res.ok) return null;
    const body = (await res.json()) as { appId?: unknown; payload?: unknown };
    if (body.appId !== APP_ID) return null;
    return validateSharedPayload(body.payload);
  } catch {
    return null;
  }
}
