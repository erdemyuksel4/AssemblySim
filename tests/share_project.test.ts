import { describe, it, expect, beforeEach } from 'vitest';
import { WorkspaceManager } from '../src/workspace/workspaceManager';
import {
  encodeProjectToShareHash,
  decodeShareHash,
  buildShareUrl,
  extractShareToken,
} from '../src/workspace/shareCodec';

describe('Serverless URL Project Sharing (shareCodec + WorkspaceManager)', () => {
  beforeEach(() => {
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
  });

  it('encodes and decodes a multi-file project with hardware settings and Turkish text', async () => {
    const ws = new WorkspaceManager();
    ws.renameCurrentProject('Türkçe Örnek Proje');
    ws.getProject().cpuArch = '80386';
    ws.getProject().asmSyntax = 'gas';
    ws.getProject().memoryMode = 'pc';
    ws.saveToStorage();

    const secondFile = ws.createFile('ekran.asm', '; Ekran modülü\nmovl $1, %eax\n');
    ws.setEntryFile(secondFile.id);
    ws.setActiveFile(secondFile.id);

    const hash = await encodeProjectToShareHash(ws.getProject());
    expect(hash.startsWith('#share=')).toBe(true);

    const url = buildShareUrl('https://example.github.io/AssemblySim/#old-hash', hash);
    expect(url).toBe(`https://example.github.io/AssemblySim/${hash}`);

    const decoded = await decodeShareHash(url);
    expect(decoded).not.toBeNull();
    expect(decoded!.n).toBe('Türkçe Örnek Proje');
    expect(decoded!.arch).toBe('80386');
    expect(decoded!.syn).toBe('gas');
    expect(decoded!.mem).toBe('pc');
    expect(decoded!.f).toHaveLength(2);
    expect(decoded!.f[1].n).toBe('ekran.asm');
    expect(decoded!.f[1].c).toContain('movl $1, %eax');
    expect(decoded!.e).toBe(1);
    expect(decoded!.a).toBe(1);
  });

  it('returns null for invalid or corrupted share hashes', async () => {
    expect(extractShareToken('')).toBeNull();
    expect(extractShareToken('#other=123')).toBeNull();
    expect(await decodeShareHash('#share=')).toBeNull();
    expect(await decodeShareHash('#share=x:invalid')).toBeNull();
    expect(await decodeShareHash('#share=z:not-valid-deflate-data')).toBeNull();
    expect(await decodeShareHash('#share=u:bm90LWpzb24')).toBeNull();
  });

  it('imports a shared project into WorkspaceManager without overwriting existing projects', async () => {
    const senderWs = new WorkspaceManager();
    senderWs.renameCurrentProject('Paylaşılan Hesaplayıcı');
    senderWs.getProject().cpuArch = '80286';
    senderWs.saveToStorage();
    senderWs.createFile('yardimci.asm', 'ADD AX, BX\nRET');

    const hash = await encodeProjectToShareHash(senderWs.getProject());
    const payload = await decodeShareHash(hash);
    expect(payload).not.toBeNull();

    const receiverWs = new WorkspaceManager();
    receiverWs.renameCurrentProject('Kendi Projem');
    const originalId = receiverWs.getProject().id;

    const ok = receiverWs.importSharedProject(payload!);
    expect(ok).toBe(true);

    const activeProj = receiverWs.getProject();
    expect(activeProj.id).not.toBe(originalId);
    expect(activeProj.name).toBe('Paylaşılan Hesaplayıcı');
    expect(activeProj.cpuArch).toBe('80286');
    expect(activeProj.files.some(f => f.name === 'yardimci.asm')).toBe(true);

    // Original project must still exist in the projects list
    const list = receiverWs.getProjectsList();
    expect(list.some(p => p.id === originalId && p.name === 'Kendi Projem')).toBe(true);
  });
});
