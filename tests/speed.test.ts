import { describe, it, expect } from 'vitest';
import {
  getSpeedExecutionConfig,
  formatSpeedLabel,
  SPEED_LEVEL_TWO_SEC,
  SPEED_LEVEL_ONE_SEC,
  SPEED_LEVEL_CPU_MAX,
  SPEED_LEVEL_HOST_MAX,
} from '../src/ui/main';

describe('Execution Speed Level & CPU Clock Settings', () => {
  it('sets 2 seconds per step (0.5 Hz) at level 0', () => {
    const cfg = getSpeedExecutionConfig(SPEED_LEVEL_TWO_SEC, '8086');
    expect(cfg.isHostMax).toBe(false);
    expect(cfg.batchSize).toBe(1);
    expect(cfg.delayMs).toBe(2000);
    expect(cfg.hz).toBeCloseTo(0.5, 5);
    expect(formatSpeedLabel(SPEED_LEVEL_TWO_SEC, '8086')).toBe('2 sn/adım');
  });

  it('sets 1 second per step (1 Hz) at level 10', () => {
    const cfg = getSpeedExecutionConfig(SPEED_LEVEL_ONE_SEC, '8086');
    expect(cfg.isHostMax).toBe(false);
    expect(cfg.batchSize).toBe(1);
    expect(cfg.delayMs).toBe(1000);
    expect(cfg.hz).toBeCloseTo(1, 5);
    expect(formatSpeedLabel(SPEED_LEVEL_ONE_SEC, '8086')).toBe('1 sn/adım');
  });

  it('supports intermediate values smoothly and monotonically', () => {
    const slowMid = getSpeedExecutionConfig(5, '8086');
    expect(slowMid.batchSize).toBe(1);
    expect(slowMid.delayMs).toBeGreaterThan(1000);
    expect(slowMid.delayMs).toBeLessThan(2000);

    const mid1 = getSpeedExecutionConfig(35, '8086');
    const mid2 = getSpeedExecutionConfig(55, '8086');
    expect(mid1.hz!).toBeGreaterThan(1);
    expect(mid2.hz!).toBeGreaterThan(mid1.hz!);
  });

  it('matches selected CPU historical max clock at level 80', () => {
    const cfg8086 = getSpeedExecutionConfig(SPEED_LEVEL_CPU_MAX, '8086');
    expect(cfg8086.hz).toBeCloseTo(10_000_000, -2);
    expect(cfg8086.batchSize).toBe(100000);
    expect(formatSpeedLabel(SPEED_LEVEL_CPU_MAX, '8086')).toBe('10 MHz');

    const cfg386 = getSpeedExecutionConfig(SPEED_LEVEL_CPU_MAX, '80386');
    expect(cfg386.hz).toBeCloseTo(33_000_000, -2);
    expect(formatSpeedLabel(SPEED_LEVEL_CPU_MAX, '80386')).toBe('33 MHz');

    const cfgPentium = getSpeedExecutionConfig(SPEED_LEVEL_CPU_MAX, 'pentium');
    expect(cfgPentium.hz).toBeCloseTo(200_000_000, -3);
    expect(formatSpeedLabel(SPEED_LEVEL_CPU_MAX, 'pentium')).toBe('200 MHz');

    const cfgX64 = getSpeedExecutionConfig(SPEED_LEVEL_CPU_MAX, 'x86_64');
    expect(cfgX64.hz).toBeCloseTo(3_000_000_000, -4);
    expect(formatSpeedLabel(SPEED_LEVEL_CPU_MAX, 'x86_64')).toBe('3 GHz');
  });

  it('uses uncapped host max at level 100', () => {
    const cfg = getSpeedExecutionConfig(SPEED_LEVEL_HOST_MAX, '8086');
    expect(cfg.isHostMax).toBe(true);
    expect(cfg.hz).toBeNull();
    expect(cfg.delayMs).toBe(0);
    expect(formatSpeedLabel(SPEED_LEVEL_HOST_MAX, '8086')).toBe('PC Maks');
  });

  it('clamps out-of-range levels safely', () => {
    expect(getSpeedExecutionConfig(-10, '8086').delayMs).toBe(2000);
    expect(getSpeedExecutionConfig(999, '8086').isHostMax).toBe(true);
  });
});
