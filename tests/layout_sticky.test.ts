/**
 * tests/layout_sticky.test.ts
 *
 * Automated Test Suite for Requirement R4: Sticky CPU Register Panel.
 * Verifies that the CPU and Register panel (.cpu-section) remains sticky during
 * desktop scrolling with appropriate viewport-constrained height and overflow,
 * and reverts to static positioning in stacked mobile/tablet viewports (<= 1080px).
 */

import { describe, it, expect, beforeEach } from 'vitest';
declare function require(id: string): any;
const fs: { readFileSync: (path: string, encoding: string) => string; existsSync: (path: string) => boolean } = require('fs');
const path: { resolve: (...paths: string[]) => string } = require('path');
declare const process: { cwd: () => string };

describe('Requirement R4: Sticky CPU & Register Panel Layout', () => {
  let css: string;

  beforeEach(() => {
    const cssPath = path.resolve(process.cwd(), 'src/style.css');
    css = fs.readFileSync(cssPath, 'utf-8');
  });

  // --------------------------------------------------------------------------
  // Desktop Sticky Layout Rules
  // --------------------------------------------------------------------------
  describe('Desktop Sticky Configuration (.cpu-section)', () => {
    let cpuSectionBlock: string;

    beforeEach(() => {
      // Extract the desktop .cpu-section rule block (before media queries)
      const match = css.match(/\/\* Right Column: Registers, Segments, Pointers & Memory \*\/\s*\.cpu-section\s*\{([\s\S]*?)\}/);
      expect(match).toBeTruthy();
      cpuSectionBlock = match ? match[1] : '';
    });

    it('R4-DESK-1: has position: sticky declared', () => {
      expect(cpuSectionBlock).toMatch(/position:\s*sticky\s*;/);
    });

    it('R4-DESK-2: has top offset matching topbar spacing (top: 6px)', () => {
      expect(cpuSectionBlock).toMatch(/top:\s*6px\s*;/);
    });

    it('R4-DESK-3: has z-index layering defined (z-index: 10)', () => {
      expect(cpuSectionBlock).toMatch(/z-index:\s*10\s*;/);
    });

    it('R4-DESK-4: constrains max-height relative to viewport and topbar', () => {
      expect(cpuSectionBlock).toMatch(/max-height:\s*calc\(100vh\s*-\s*var\(--topbar-height,\s*35px\)\s*-\s*20px\)\s*;/);
    });

    it('R4-DESK-5: enables internal vertical scrolling with overflow-y: auto', () => {
      expect(cpuSectionBlock).toMatch(/overflow-y:\s*auto\s*;/);
    });

    it('R4-DESK-6: sets scrollbar-width to thin for sleek UI aesthetics', () => {
      expect(cpuSectionBlock).toMatch(/scrollbar-width:\s*thin\s*;/);
    });

    it('R4-DESK-7: retains align-self: start for proper CSS Grid sticky adherence', () => {
      expect(cpuSectionBlock).toMatch(/align-self:\s*start\s*;/);
    });

    it('R4-DESK-8: maintains full width inside its grid column', () => {
      expect(cpuSectionBlock).toMatch(/width:\s*100%\s*;/);
      expect(cpuSectionBlock).toMatch(/max-width:\s*100%\s*;/);
    });
  });

  // --------------------------------------------------------------------------
  // Responsive Fallback Rules (<= 1080px)
  // --------------------------------------------------------------------------
  describe('Responsive Mobile/Tablet Configuration (@media (max-width: 1080px))', () => {
    let mediaSectionBlock: string;

    beforeEach(() => {
      const match = css.match(/@media\s*\(\s*max-width:\s*1080px\s*\)\s*\{([\s\S]*?)\n\}\s*\n\s*@media/);
      expect(match).toBeTruthy();
      mediaSectionBlock = match ? match[1] : '';
    });

    it('R4-RESP-1: media query @media (max-width: 1080px) exists', () => {
      expect(css).toContain('@media (max-width: 1080px)');
    });

    it('R4-RESP-2: overrides position to static on screens <= 1080px', () => {
      const cpuBlockMatch = mediaSectionBlock.match(/\.cpu-section\s*\{([\s\S]*?)\}/);
      expect(cpuBlockMatch).toBeTruthy();
      const cpuRules = cpuBlockMatch ? cpuBlockMatch[1] : '';
      expect(cpuRules).toMatch(/position:\s*static\s*;/);
    });

    it('R4-RESP-3: sets align-self to stretch in stacked layout', () => {
      const cpuBlockMatch = mediaSectionBlock.match(/\.cpu-section\s*\{([\s\S]*?)\}/);
      expect(cpuBlockMatch).toBeTruthy();
      const cpuRules = cpuBlockMatch ? cpuBlockMatch[1] : '';
      expect(cpuRules).toMatch(/align-self:\s*stretch\s*;/);
    });

    it('R4-RESP-4: resets max-height to none to prevent unnecessary double scrollbars', () => {
      const cpuBlockMatch = mediaSectionBlock.match(/\.cpu-section\s*\{([\s\S]*?)\}/);
      expect(cpuBlockMatch).toBeTruthy();
      const cpuRules = cpuBlockMatch ? cpuBlockMatch[1] : '';
      expect(cpuRules).toMatch(/max-height:\s*none\s*;/);
    });

    it('R4-RESP-5: resets overflow-y to visible in responsive layout', () => {
      const cpuBlockMatch = mediaSectionBlock.match(/\.cpu-section\s*\{([\s\S]*?)\}/);
      expect(cpuBlockMatch).toBeTruthy();
      const cpuRules = cpuBlockMatch ? cpuBlockMatch[1] : '';
      expect(cpuRules).toMatch(/overflow-y:\s*visible\s*;/);
    });
  });

  // --------------------------------------------------------------------------
  // Parent Scroll Ancestor Compatibility
  // --------------------------------------------------------------------------
  describe('Parent Hierarchy Compatibility for Sticky Behavior', () => {
    it('R4-COMPAT-1: .app-main-content has overflow-y: auto as scrolling ancestor', () => {
      const match = css.match(/\.app-main-content\s*\{([\s\S]*?)\}/);
      expect(match).toBeTruthy();
      const rules = match ? match[1] : '';
      expect(rules).toMatch(/overflow-y:\s*auto\s*;/);
    });

    it('R4-COMPAT-2: .main-layout does NOT set overflow: hidden which would trap sticky positioning', () => {
      const match = css.match(/\.main-layout\s*\{([\s\S]*?)\}/);
      expect(match).toBeTruthy();
      const rules = match ? match[1] : '';
      expect(rules).not.toMatch(/overflow:\s*hidden\s*;/);
      expect(rules).not.toMatch(/overflow-y:\s*hidden\s*;/);
    });

    it('R4-COMPAT-3: .main-layout uses align-items: start to permit child sticky scrolling', () => {
      const match = css.match(/\.main-layout\s*\{([\s\S]*?)\}/);
      expect(match).toBeTruthy();
      const rules = match ? match[1] : '';
      expect(rules).toMatch(/align-items:\s*start\s*;/);
    });
  });

  // --------------------------------------------------------------------------
  // Distribution Artifact Synchronization
  // --------------------------------------------------------------------------
  describe('Build Output Synchronization', () => {
    it('R4-BUILD-1: docs/style.css contains the sticky rules', () => {
      const docsCssPath = path.resolve(process.cwd(), 'docs/style.css');
      if (fs.existsSync(docsCssPath)) {
        const docsCss = fs.readFileSync(docsCssPath, 'utf-8');
        expect(docsCss).toMatch(/\.cpu-section\s*\{[^}]*position:\s*sticky/);
      }
    });

    it('R4-BUILD-2: dist/style.css contains the sticky rules', () => {
      const distCssPath = path.resolve(process.cwd(), 'dist/style.css');
      if (fs.existsSync(distCssPath)) {
        const distCss = fs.readFileSync(distCssPath, 'utf-8');
        expect(distCss).toMatch(/\.cpu-section\s*\{[^}]*position:\s*sticky/);
      }
    });
  });
});
