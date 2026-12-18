import { describe, expect, it } from 'vitest';
import { importeDelMes, tocaEsteMes } from './importe-del-mes';

const el = (y: number, m: number, d = 20) => new Date(y, m - 1, d, 12);

// Un seguro de $480 cada seis meses, con los cobros en octubre y abril.
// Importes inventados: el repo es público.
const SEGURO = { amount: 480, frequency: 'semiannual', anchorMonth: 10 };
const pagado = (amount: number, actualAmount: number | null = null) => ({ status: 'paid', amount, actualAmount });

describe('importeDelMes — recibos que no son mensuales', () => {
  it('en un mes que no le toca no cuenta nada', () => {
    expect(tocaEsteMes(SEGURO, el(2026, 11))).toBe(false);
    expect(importeDelMes(SEGURO, el(2026, 11))).toBe(0);
    expect(importeDelMes(SEGURO, el(2027, 1))).toBe(0);
  });

  it('en su mes, sin pagar, cuenta su importe', () => {
    expect(tocaEsteMes(SEGURO, el(2027, 4))).toBe(true);
    expect(importeDelMes(SEGURO, el(2027, 4))).toBe(480);
  });

  it('pagado, cuenta lo que de verdad se cobró, no el importe de la ficha', () => {
    // El caso: el seguro era mensual ($83.40) y se pasó a semestral
    // después de cobrarse octubre.
    expect(importeDelMes({ ...SEGURO, currentRecord: pagado(83.4) }, el(2026, 10))).toBe(83.4);
    expect(importeDelMes({ ...SEGURO, currentRecord: pagado(480, 463.9) }, el(2027, 4))).toBe(463.9);
  });

  it('un pago registrado en un mes que no tocaba sí cuenta: ese dinero salió', () => {
    const r = { ...SEGURO, currentRecord: pagado(480) };
    expect(tocaEsteMes(r, el(2026, 12))).toBe(true);
    expect(importeDelMes(r, el(2026, 12))).toBe(480);
  });

  it('un registro pendiente no es un pago', () => {
    const r = { ...SEGURO, currentRecord: { status: 'pending', amount: 480, actualAmount: null } };
    expect(importeDelMes(r, el(2026, 11))).toBe(0);
  });
});

describe('importeDelMes — los mensuales siguen igual', () => {
  const RENTA = { amount: 1650, frequency: 'monthly', anchorMonth: null };

  it('todos los meses cuentan su importe', () => {
    for (let m = 1; m <= 12; m++) expect(importeDelMes(RENTA, el(2026, m))).toBe(1650);
  });

  it('sin frecuencia (filas viejas) es mensual', () => {
    expect(importeDelMes({ amount: 80 }, el(2026, 11))).toBe(80);
  });
});

describe('importeDelMes — recibos en pausa', () => {
  // Una suscripción de $25 del día 10, parada del 20 de octubre al 15 de
  // diciembre: el cobro del 10 de diciembre cayó en la pausa.
  const REANUDADA = {
    amount: 25,
    frequency: 'monthly',
    dueDay: 10,
    pausas: [{ desde: new Date(2026, 9, 20, 12).toISOString(), hasta: new Date(2026, 11, 15, 12).toISOString() }],
  };

  it('reanudada después del día de cobro, este mes no le toca ni cuenta', () => {
    expect(tocaEsteMes(REANUDADA, el(2026, 12, 20))).toBe(false);
    expect(importeDelMes(REANUDADA, el(2026, 12, 20))).toBe(0);
  });

  it('el mes siguiente vuelve a contar entera', () => {
    expect(tocaEsteMes(REANUDADA, el(2027, 1, 5))).toBe(true);
    expect(importeDelMes(REANUDADA, el(2027, 1, 5))).toBe(25);
  });

  it('en pausa, el cobro de este mes no cuenta', () => {
    const enPausa = { amount: 25, frequency: 'monthly', dueDay: 10, pausedAt: new Date(2026, 11, 1, 12).toISOString() };
    expect(importeDelMes(enPausa, el(2026, 12, 5))).toBe(0);
  });

  it('lo que se pagó este mes cuenta aunque luego se pausara: ese dinero salió', () => {
    const pagadaYPausada = {
      amount: 25,
      frequency: 'monthly',
      dueDay: 10,
      pausedAt: new Date(2026, 11, 1, 12).toISOString(),
      currentRecord: pagado(25),
    };
    expect(importeDelMes(pagadaYPausada, el(2026, 12, 5))).toBe(25);
  });

  it('sin el día de cobro no se puede saber, y cuenta como siempre', () => {
    const { dueDay: _sinDia, ...sinDia } = REANUDADA;
    expect(importeDelMes(sinDia, el(2026, 12, 20))).toBe(25);
  });
});
