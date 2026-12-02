/**
 * tests/conditional_scroll.test.ts
 *
 * Automated Test Suite for Requirement R3: Conditional CRT Auto-Scroll.
 * Verifies that the viewport only auto-scrolls to the CRT display when screen output
 * (VRAM write, teletype, video mode change) or keyboard input wait actually occurs,
 * and ensures idempotent behavior (at most once per execution run).
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { CPU } from '../src/cpu/cpu.js';
import { Assembler } from '../src/assembler/assembler.js';
declare function require(id: string): any;
const fs: { readFileSync: (path: string, encoding: string) => string } = require('fs');
const path: { resolve: (...paths: string[]) => string } = require('path');
declare const process: { cwd: () => string };

describe('Requirement R3: Conditional CRT Auto-Scroll', () => {

  // --------------------------------------------------------------------------
  // Static Source Code Integrity Verification
  // --------------------------------------------------------------------------
  describe('Source Code Verification in src/ui/main.ts', () => {
    let mainTsContent: string;

    beforeEach(() => {
      const mainTsPath = path.resolve(process.cwd(), 'src/ui/main.ts');
      mainTsContent = fs.readFileSync(mainTsPath, 'utf-8');
    });

    it('R3-SRC-1: hasScrolledToCrtThisRun state property is declared on App', () => {
      expect(mainTsContent).toMatch(/private\s+hasScrolledToCrtThisRun:\s*boolean\s*=\s*false;/);
    });

    it('R3-SRC-2: triggerCrtAutoScrollIfNeeded helper method is defined with idempotency guard', () => {
      expect(mainTsContent).toContain('triggerCrtAutoScrollIfNeeded');
      expect(mainTsContent).toMatch(/triggerCrtAutoScrollIfNeeded\(\):\s*void\s*\{[^}]*if\s*\(\s*this\.hasScrolledToCrtThisRun\b[^)]*\)\s*return;/);
      expect(mainTsContent).toMatch(/this\.hasScrolledToCrtThisRun\s*=\s*true;/);
      expect(mainTsContent).toMatch(/document\.getElementById\(['"]console-container['"]\)\?\.scrollIntoView\(\s*\{\s*behavior:\s*['"]smooth['"],\s*block:\s*['"]nearest['"]\s*\}\s*\);/);
    });

    it('R3-SRC-3: handleRun() resets hasScrolledToCrtThisRun and does NOT unconditionally scroll', () => {
      // Find the handleRun method block
      const handleRunMatch = mainTsContent.match(/private\s+handleRun\(\):\s*void\s*\{([\s\S]*?)(private\s+[a-zA-Z0-9_]+\s*\(|\}\s*$)/);
      expect(handleRunMatch).toBeTruthy();
      const handleRunBody = handleRunMatch ? handleRunMatch[1] : '';

      // Must reset the flag
      expect(handleRunBody).toMatch(/this\.hasScrolledToCrtThisRun\s*=\s*false;/);

      // Must NOT contain unconditional scroll at start of handleRun before isRunning = true
      const beforeIsRunning = handleRunBody.split(/this\.isRunning\s*=\s*true;/)[0];
      expect(beforeIsRunning).not.toContain('scrollIntoView');
    });

    it('R3-SRC-4: onVramWrite wires triggerCrtAutoScrollIfNeeded when isRunning is true', () => {
      const vramWiringMatch = mainTsContent.match(/this\.cpu\.mem\.onVramWrite\s*=\s*\(phys:\s*number,\s*val:\s*number\)\s*=>\s*\{([\s\S]*?)\};/);
      expect(vramWiringMatch).toBeTruthy();
      const vramWiringBody = vramWiringMatch ? vramWiringMatch[1] : '';
      expect(vramWiringBody).toMatch(/if\s*\(\s*this\.isRunning\s*\)\s*\{[^}]*this\.triggerCrtAutoScrollIfNeeded\(\);[^}]*\}/);
    });

    it('R3-SRC-5: stepLoop in handleRun triggers auto-scroll on waitingForInput', () => {
      expect(mainTsContent).toMatch(/if\s*\(\s*info\.waitingForInput\s*\)\s*\{[^}]*this\.triggerCrtAutoScrollIfNeeded\(\);/);
    });

    it('R3-SRC-6: handleNext triggers auto-scroll on waitingForInput', () => {
      const handleNextMatch = mainTsContent.match(/private\s+handleNext\(\):\s*void\s*\{([\s\S]*?)private\s+syncEditorToCurrentIp/);
      expect(handleNextMatch).toBeTruthy();
      const handleNextBody = handleNextMatch ? handleNextMatch[1] : '';
      expect(handleNextBody).toMatch(/if\s*\(\s*info\.waitingForInput\s*\)\s*\{[^}]*this\.triggerCrtAutoScrollIfNeeded\(\);/);
    });

    it('R3-SRC-7: handleReset resets hasScrolledToCrtThisRun', () => {
      const handleResetMatch = mainTsContent.match(/private\s+handleReset\(\):\s*void\s*\{([\s\S]*?)\n  \}/);
      expect(handleResetMatch).toBeTruthy();
      const handleResetBody = handleResetMatch ? handleResetMatch[1] : '';
      expect(handleResetBody).toMatch(/this\.hasScrolledToCrtThisRun\s*=\s*false;/);
    });
  });

  // --------------------------------------------------------------------------
  // Execution & I/O Trigger Simulation
  // --------------------------------------------------------------------------
  describe('Execution Engine Behavior Tests', () => {
    let cpu: CPU;
    let scrollTriggerCount: number;
    let hasScrolledThisRun: boolean;

    const triggerAutoScroll = vi.fn(() => {
      if (!hasScrolledThisRun) {
        hasScrolledThisRun = true;
        scrollTriggerCount++;
      }
    });

    beforeEach(() => {
      cpu = new CPU();
      scrollTriggerCount = 0;
      hasScrolledThisRun = false;
      triggerAutoScroll.mockClear();

      // Mirror the exact wiring from App in main.ts
      cpu.mem.onVramWrite = () => {
        triggerAutoScroll();
      };
    });

    it('R3-BEH-1: pure arithmetic/logic program (MOV, ADD, SUB, HLT) never triggers auto-scroll', () => {
      const code = `
        ORG 100H
        MOV AX, 1234H
        MOV BX, 5678H
        ADD AX, BX
        SUB BX, 1000H
        HLT
      `;
      const res = Assembler.assemble(code);
      expect(res.errors.length).toBe(0);

      cpu.loadCOM(res.bytes, res.origin);
      cpu.runChunk(100);

      expect(cpu.halted).toBe(true);
      expect(cpu.regs.ax).toBe(0x68AC);
      expect(scrollTriggerCount).toBe(0);
      expect(triggerAutoScroll).not.toHaveBeenCalled();
    });

    it('R3-BEH-2: BIOS INT 10h AH=0Eh teletype output triggers auto-scroll', () => {
      const code = `
        ORG 100H
        MOV AH, 0EH
        MOV AL, 'Z'
        INT 10H
        HLT
      `;
      const res = Assembler.assemble(code);
      expect(res.errors.length).toBe(0);

      cpu.loadCOM(res.bytes, res.origin);
      cpu.runChunk(100);

      expect(cpu.halted).toBe(true);
      expect(scrollTriggerCount).toBe(1); // Idempotent: exactly 1 scroll triggered despite multiple byte writes
      // VRAM text buffer contains 'Z'
      expect(cpu.mem.data.slice(0xB8000, 0xBA000)).toContain('Z'.charCodeAt(0));
    });

    it('R3-BEH-3: Direct VRAM write to text segment (0B800h:0000h) triggers auto-scroll', () => {
      const code = `
        ORG 100H
        MOV AX, 0B800H
        MOV ES, AX
        MOV BYTE PTR [ES:0], 43H ; 'C'
        HLT
      `;
      const res = Assembler.assemble(code);
      expect(res.errors.length).toBe(0);

      cpu.loadCOM(res.bytes, res.origin);
      cpu.runChunk(100);

      expect(cpu.halted).toBe(true);
      expect(scrollTriggerCount).toBe(1);
      expect(cpu.mem.data[0xB8000]).toBe(0x43);
    });

    it('R3-BEH-4: Direct graphics VRAM write to 0A000h triggers auto-scroll', () => {
      const code = `
        ORG 100H
        MOV AX, 0A000H
        MOV ES, AX
        MOV BYTE PTR [ES:100H], 0EH ; Yellow pixel
        HLT
      `;
      const res = Assembler.assemble(code);
      expect(res.errors.length).toBe(0);

      cpu.loadCOM(res.bytes, res.origin);
      cpu.runChunk(100);

      expect(cpu.halted).toBe(true);
      expect(scrollTriggerCount).toBe(1);
      expect(cpu.mem.data[0xA0100]).toBe(0x0E);
    });

    it('R3-BEH-5: BIOS INT 10h AH=00h (Set Video Mode) triggers auto-scroll', () => {
      const code = `
        ORG 100H
        MOV AH, 00H
        MOV AL, 13H
        INT 10H
        HLT
      `;
      const res = Assembler.assemble(code);
      expect(res.errors.length).toBe(0);

      cpu.loadCOM(res.bytes, res.origin);
      cpu.runChunk(100);

      expect(cpu.halted).toBe(true);
      expect(scrollTriggerCount).toBe(1);
      expect(cpu.mem.data[0x0449]).toBe(0x13);
    });

    it('R3-BEH-6: BIOS INT 16h AH=00h keyboard input wait triggers auto-scroll', () => {
      const code = `
        ORG 100H
        MOV AH, 00H
        INT 16H
        HLT
      `;
      const res = Assembler.assemble(code);
      expect(res.errors.length).toBe(0);

      cpu.loadCOM(res.bytes, res.origin);

      // Step 1: MOV AH, 00h
      let stepInfo = cpu.step();
      expect(stepInfo.waitingForInput).toBe(false);
      expect(scrollTriggerCount).toBe(0);

      // Step 2: INT 16h (buffer empty -> waitingForInput is true)
      stepInfo = cpu.step();
      expect(stepInfo.waitingForInput).toBe(true);

      // In main.ts, waitingForInput calls triggerCrtAutoScrollIfNeeded()
      if (stepInfo.waitingForInput) {
        triggerAutoScroll();
      }

      expect(scrollTriggerCount).toBe(1);
    });

    it('R3-BEH-7: DOS INT 21h AH=01h console input wait triggers auto-scroll', () => {
      const code = `
        ORG 100H
        MOV AH, 01H
        INT 21H
        HLT
      `;
      const res = Assembler.assemble(code);
      expect(res.errors.length).toBe(0);

      cpu.loadCOM(res.bytes, res.origin);
      cpu.step(); // MOV AH, 01h
      const stepInfo = cpu.step(); // INT 21h

      expect(stepInfo.waitingForInput).toBe(true);
      if (stepInfo.waitingForInput) {
        triggerAutoScroll();
      }
      expect(scrollTriggerCount).toBe(1);
    });

    it('R3-BEH-8: DOS INT 21h AH=02h single char output triggers auto-scroll via teletype', () => {
      const code = `
        ORG 100H
        MOV AH, 02H
        MOV DL, 45H ; 'E'
        INT 21H
        HLT
      `;
      const res = Assembler.assemble(code);
      expect(res.errors.length).toBe(0);

      cpu.loadCOM(res.bytes, res.origin);
      cpu.runChunk(100);

      expect(cpu.halted).toBe(true);
      expect(scrollTriggerCount).toBe(1);
      expect(cpu.mem.data.slice(0xB8000, 0xBA000)).toContain(0x45);
    });

    it('R3-BEH-9: Idempotency - writing 100 characters in a loop triggers auto-scroll exactly ONCE', () => {
      const code = `
        ORG 100H
        MOV CX, 100
        MOV AH, 0EH
        MOV AL, '*'
      PRINT_LOOP:
        INT 10H
        LOOP PRINT_LOOP
        HLT
      `;
      const res = Assembler.assemble(code);
      expect(res.errors.length).toBe(0);

      cpu.loadCOM(res.bytes, res.origin);
      cpu.runChunk(5000);

      expect(cpu.halted).toBe(true);
      expect(scrollTriggerCount).toBe(1); // Crucial: must be exactly 1, not 100
    });

    it('R3-BEH-10: Multi-run state reset - allows scrolling on subsequent runs if output occurs', () => {
      // Run 1: writes to VRAM
      const code1 = `
        ORG 100H
        MOV AH, 0EH
        MOV AL, '1'
        INT 10H
        HLT
      `;
      const res1 = Assembler.assemble(code1);
      cpu.loadCOM(res1.bytes, res1.origin);
      cpu.runChunk(100);
      expect(scrollTriggerCount).toBe(1);

      // Simulation of Reset / New Run
      hasScrolledThisRun = false;

      // Run 2: pure arithmetic (no I/O)
      const code2 = `
        ORG 100H
        MOV AX, 10
        ADD AX, 20
        HLT
      `;
      const res2 = Assembler.assemble(code2);
      cpu.loadCOM(res2.bytes, res2.origin);
      cpu.runChunk(100);
      expect(scrollTriggerCount).toBe(1); // Still 1, didn't trigger

      // Simulation of New Run
      hasScrolledThisRun = false;

      // Run 3: writes to VRAM
      const code3 = `
        ORG 100H
        MOV AH, 0EH
        MOV AL, '3'
        INT 10H
        HLT
      `;
      const res3 = Assembler.assemble(code3);
      cpu.loadCOM(res3.bytes, res3.origin);
      cpu.runChunk(100);
      expect(scrollTriggerCount).toBe(2); // Now 2
    });
  });

  // --------------------------------------------------------------------------
  // DOM Scroll Options Verification
  // --------------------------------------------------------------------------
  describe('DOM Integration Contract', () => {
    it('R3-DOM-1: calls scrollIntoView with smooth behavior and nearest block alignment', () => {
      const mockConsoleContainer = {
        id: 'console-container',
        scrollIntoView: vi.fn(),
      };

      // Mock global document if not present
      const originalDocument = (globalThis as any).document;
      (globalThis as any).document = {
        getElementById: vi.fn((id: string) => {
          if (id === 'console-container') return mockConsoleContainer;
          return null;
        }),
      };

      try {
        let hasScrolled = false;
        const trigger = () => {
          if (hasScrolled) return;
          hasScrolled = true;
          document.getElementById('console-container')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        };

        trigger();
        expect(mockConsoleContainer.scrollIntoView).toHaveBeenCalledTimes(1);
        expect(mockConsoleContainer.scrollIntoView).toHaveBeenCalledWith({
          behavior: 'smooth',
          block: 'nearest',
        });

        // Second call is guarded
        trigger();
        expect(mockConsoleContainer.scrollIntoView).toHaveBeenCalledTimes(1);
      } finally {
        (globalThis as any).document = originalDocument;
      }
    });
  });
});
