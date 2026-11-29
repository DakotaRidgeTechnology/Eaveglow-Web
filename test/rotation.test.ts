import { rotationPeriod, shiftPlan, shiftState, todaysShift } from '../src/engine/rotation';
import { compileLook, toStateJson, EffectCatalog } from '../src/engine/segmentCompiler';

describe('moving the lit lights each day', () => {
  it('each weekday gets a shift, neighbouring days differ, every shift is used', () => {
    // Every 4th light: Mon 0, Tue 1, Wed 2, Thu 3, Fri 0, Sat 1, Sun 2.
    expect(shiftPlan(4)).toEqual([
      { shift: 0, dow: 0b0010001 },
      { shift: 1, dow: 0b0100010 },
      { shift: 2, dow: 0b1000100 },
      { shift: 3, dow: 0b0001000 },
    ]);
    expect(shiftPlan(4).reduce((m, p) => m | p.dow, 0)).toBe(0b1111111);
    expect(shiftPlan(1)).toEqual([]);
    expect(shiftPlan(10)).toHaveLength(7);
    expect(todaysShift(4, new Date(2026, 10, 25))).toBe(2); // a Wednesday
    expect(todaysShift(1, new Date(2026, 10, 25))).toBe(0);
  });

  it('only when turned on and the spacing leaves lights off', () => {
    const zones = [{ id: 'a', name: 'a', start: 0, length: 10 }];
    expect(rotationPeriod({ totalPixels: 10, zones, spacing: { lit: 1, skip: 3 }, rotateSpacing: true })).toBe(4);
    expect(rotationPeriod({ totalPixels: 10, zones, spacing: { lit: 1, skip: 3 } })).toBe(1);
    expect(rotationPeriod({ totalPixels: 10, zones, rotateSpacing: true })).toBe(1);
  });

  it("presets set only the offset; saved looks leave it alone", () => {
    expect(shiftState(2, 3)).toEqual({ seg: [{ id: 0, of: 2 }, { id: 1, of: 2 }, { id: 2, of: 2 }] });
    const c = compileLook({ totalPixels: 10, zones: [] }, { id: 't', name: 't', emoji: '', layers: [{ target: { kind: 'all' }, effect: ['Solid'], palette: [], colors: [[255, 0, 0]], speed: 128, intensity: 128 }] }, new EffectCatalog(['Solid'], ['Default']));
    expect((toStateJson(c, 0, 7, 3).seg[0] as any).of).toBe(3);
    expect('of' in (toStateJson(c, 0, 7, null).seg[0] as any)).toBe(false);
  });
});
