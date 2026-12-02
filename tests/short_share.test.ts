import { describe, it, expect, beforeEach } from 'vitest';
import { WorkspaceManager } from '../src/workspace/workspaceManager';
import { SHARE_API, createShortShareUrl, extractShortShareId, fetchShortShare } from '../src/workspace/shortLinkClient';

type Call = { url: string; init?: RequestInit };

function fakeFetch(status: number, body: unknown, calls: Call[] = []) {
  return async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  };
}

describe('Short share links (ShortLink service)', () => {
  beforeEach(() => {
    if (typeof localStorage !== 'undefined') localStorage.clear();
  });

  it('extracts only well-formed #s=<id> hashes', () => {
    expect(extractShortShareId('#s=AbC12_-')).toBe('AbC12_-');
    expect(extractShortShareId('#share=z:abc')).toBeNull();
    expect(extractShortShareId('#s=ab')).toBeNull();
    expect(extractShortShareId('#s=../x')).toBeNull();
    expect(extractShortShareId('')).toBeNull();
  });

  it('stores the project and returns a link to the same page', async () => {
    const ws = new WorkspaceManager();
    ws.renameCurrentProject('Kısa Link');
    const calls: Call[] = [];
    const url = await createShortShareUrl(
      ws.getProject(),
      'https://example.github.io/AssemblySim/?x=1#old',
      fakeFetch(201, { id: 'Ab12345' }, calls)
    );
    expect(url).toBe('https://example.github.io/AssemblySim/?x=1#s=Ab12345');
    expect(calls[0].url).toBe(`${SHARE_API}/create`);
    const sent = JSON.parse(String(calls[0].init?.body));
    expect(sent.appId).toBe('assemblysim');
    expect(sent.payload.n).toBe('Kısa Link');
    expect(sent.payload.f.length).toBeGreaterThan(0);
  });

  it('throws when the server refuses, so the caller can fall back to the long link', async () => {
    const ws = new WorkspaceManager();
    await expect(createShortShareUrl(ws.getProject(), 'http://localhost:8080/', fakeFetch(403, { error: 'origin_not_allowed' }))).rejects.toThrow();
    await expect(createShortShareUrl(ws.getProject(), 'http://localhost:8080/', fakeFetch(201, { id: '<script>' }))).rejects.toThrow();
  });

  it('fetches and validates a shared project', async () => {
    const payload = { v: 1, n: 'Ödev', f: [{ n: 'main.asm', c: 'MOV AX, 1' }] };
    const calls: Call[] = [];
    const got = await fetchShortShare('Ab12345', fakeFetch(200, { appId: 'assemblysim', createdAt: 1, payload }, calls));
    expect(calls[0].url).toBe(`${SHARE_API}/get/Ab12345`);
    expect(got?.n).toBe('Ödev');
    expect(got?.f[0].c).toBe('MOV AX, 1');
  });

  it('returns null for missing, foreign or malformed shares', async () => {
    const payload = { v: 1, n: 'X', f: [{ n: 'a.asm', c: '' }] };
    expect(await fetchShortShare('Ab12345', fakeFetch(404, { error: 'not_found' }))).toBeNull();
    expect(await fetchShortShare('Ab12345', fakeFetch(200, { appId: 'other', payload }))).toBeNull();
    expect(await fetchShortShare('Ab12345', fakeFetch(200, { appId: 'assemblysim', payload: { v: 2 } }))).toBeNull();
    const failing = async () => {
      throw new Error('offline');
    };
    expect(await fetchShortShare('Ab12345', failing)).toBeNull();
  });
});
