import { describe, expect, it } from 'vitest';
import { buildPaymentAggregates, listUnpaidMonths, mesQueSalda, monthKey, type PaidRecordInput } from './payment-aggregates';
import type { Pausa } from './pausa-pagos';

/**
 * Un recibo en pausa no acumula atrasos: sus cobros no se deben. Lo que ya se
 * debía antes de pausar se sigue debiendo, y al reanudar los meses parados no
 * vuelven como «sin pagar».
 *
 * Fechas en hora local, como las lee la app. Importes inventados.
 */

const dia = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h);
const pagado = (month: number, year: number): PaidRecordInput => ({
  month,
  year,
  amount: 25,
  actualAmount: null,
  paidAt: new Date(year, month - 1, 9).toISOString(),
});
const claves = (registros: readonly PaidRecordInput[]) => new Set(registros.map((r) => monthKey(r.year, r.month)));

/** Una suscripción de $25 del día 10, creada en septiembre de 2026. */
const CREADO = dia(2026, 9, 1);
const DIA_DE_COBRO = 10;

describe('listUnpaidMonths con pausas', () => {
  it('en pausa desde el 20 de octubre, noviembre y diciembre no se deben', () => {
    const pausas: Pausa[] = [{ desde: dia(2026, 10, 20), hasta: null }];
    const out = listUnpaidMonths(CREADO, DIA_DE_COBRO, claves([pagado(9, 2026), pagado(10, 2026)]), dia(2026, 12, 12), 'monthly', null, pausas);
    expect(out).toEqual([]);
  });

  it('lo que se debía antes de pausar se sigue debiendo', () => {
    // Sin pagar septiembre ni octubre, y pausado después del cobro de octubre.
    const pausas: Pausa[] = [{ desde: dia(2026, 10, 20), hasta: null }];
    const out = listUnpaidMonths(CREADO, DIA_DE_COBRO, new Set(), dia(2026, 12, 12), 'monthly', null, pausas);
    expect(out).toEqual([
      { month: 9, year: 2026 },
      { month: 10, year: 2026 },
    ]);
  });

  it('al reanudar, los meses parados no vuelven como atrasos; lo de después, sí', () => {
    // Parado del 20 de octubre al 15 de diciembre; visto el 12 de enero.
    const pausas: Pausa[] = [{ desde: dia(2026, 10, 20), hasta: dia(2026, 12, 15) }];
    const out = listUnpaidMonths(CREADO, DIA_DE_COBRO, claves([pagado(9, 2026), pagado(10, 2026)]), dia(2027, 1, 12), 'monthly', null, pausas);
    expect(out).toEqual([{ month: 1, year: 2027 }]);
  });

  it('sin las pausas, esos mismos meses salían como tres atrasos falsos', () => {
    const out = listUnpaidMonths(CREADO, DIA_DE_COBRO, claves([pagado(9, 2026), pagado(10, 2026)]), dia(2027, 1, 12), 'monthly', null);
    expect(out).toHaveLength(3);
  });

  it('dos pausas en la historia: cada una quita sus meses', () => {
    const pausas: Pausa[] = [
      { desde: dia(2026, 9, 5), hasta: dia(2026, 9, 20) },
      { desde: dia(2026, 11, 1), hasta: dia(2026, 11, 30) },
    ];
    const out = listUnpaidMonths(CREADO, DIA_DE_COBRO, new Set(), dia(2026, 12, 12), 'monthly', null, pausas);
    expect(out).toEqual([
      { month: 10, year: 2026 },
      { month: 12, year: 2026 },
    ]);
  });

  it('en un semestral, la pausa solo puede quitar su mes de cobro', () => {
    // Seguro de octubre y abril, día 10. Parado de marzo a mayo: abril no se debe.
    const pausas: Pausa[] = [{ desde: dia(2027, 3, 1), hasta: dia(2027, 5, 1) }];
    const out = listUnpaidMonths(CREADO, DIA_DE_COBRO, claves([pagado(10, 2026)]), dia(2027, 6, 1), 'semiannual', 10, pausas);
    expect(out).toEqual([]);
  });
});

describe('buildPaymentAggregates con pausas', () => {
  it('en pausa desde antes del cobro de este mes: el mes no pide nada', () => {
    const aggr = buildPaymentAggregates({
      createdAt: CREADO,
      dueDay: DIA_DE_COBRO,
      amount: 25,
      paidRecords: [pagado(9, 2026), pagado(10, 2026), pagado(11, 2026)],
      now: dia(2026, 12, 5),
      pausas: [{ desde: dia(2026, 12, 1), hasta: null }],
    });
    expect(aggr.isPaidThisMonth).toBe(true);
    expect(aggr.unpaidMonths).toEqual([]);
    expect(aggr.accumulatedDebt).toBe(0);
  });

  it('pausado después del cobro de este mes sin pagarlo: ese mes se debe', () => {
    const aggr = buildPaymentAggregates({
      createdAt: CREADO,
      dueDay: DIA_DE_COBRO,
      amount: 25,
      paidRecords: [pagado(9, 2026), pagado(10, 2026), pagado(11, 2026)],
      now: dia(2026, 12, 14),
      pausas: [{ desde: dia(2026, 12, 12), hasta: null }],
    });
    expect(aggr.isPaidThisMonth).toBe(false);
    expect(aggr.unpaidMonths).toEqual([{ month: 12, year: 2026 }]);
    expect(aggr.accumulatedDebt).toBe(25);
  });

  it('reanudado después del día de cobro: ese mes no se cobró y va al siguiente', () => {
    const aggr = buildPaymentAggregates({
      createdAt: CREADO,
      dueDay: DIA_DE_COBRO,
      amount: 25,
      paidRecords: [pagado(9, 2026), pagado(10, 2026)],
      now: dia(2026, 12, 20),
      pausas: [{ desde: dia(2026, 10, 20), hasta: dia(2026, 12, 15) }],
    });
    expect(aggr.isPaidThisMonth).toBe(true);
    expect(aggr.unpaidMonths).toEqual([]);
  });

  it('reanudado antes del día de cobro: el mes vuelve a contar', () => {
    const aggr = buildPaymentAggregates({
      createdAt: CREADO,
      dueDay: DIA_DE_COBRO,
      amount: 25,
      paidRecords: [pagado(9, 2026), pagado(10, 2026)],
      now: dia(2026, 12, 12),
      pausas: [{ desde: dia(2026, 10, 20), hasta: dia(2026, 12, 5) }],
    });
    expect(aggr.isPaidThisMonth).toBe(false);
    expect(aggr.unpaidMonths).toEqual([{ month: 12, year: 2026 }]);
  });

  it('lo ya pagado sigue en la historia aunque esté en pausa', () => {
    const aggr = buildPaymentAggregates({
      createdAt: CREADO,
      dueDay: DIA_DE_COBRO,
      amount: 25,
      paidRecords: [pagado(9, 2026), pagado(10, 2026)],
      now: dia(2026, 12, 12),
      pausas: [{ desde: dia(2026, 10, 20), hasta: null }],
    });
    expect(aggr.totalPaidAllTime).toBe(50);
    expect(aggr.paidCountAllTime).toBe(2);
  });
});

describe('mesQueSalda con pausas', () => {
  it('en pausa con un atraso de antes, el pago salda ese atraso', () => {
    const mes = mesQueSalda({
      createdAt: CREADO,
      dueDay: DIA_DE_COBRO,
      paidKeys: claves([pagado(9, 2026)]),
      now: dia(2026, 12, 12),
      pausas: [{ desde: dia(2026, 10, 20), hasta: null }],
    });
    expect(mes).toEqual({ month: 10, year: 2026 });
  });

  it('tras reanudar, un pago no va a un mes que estuvo parado', () => {
    const mes = mesQueSalda({
      createdAt: CREADO,
      dueDay: DIA_DE_COBRO,
      paidKeys: claves([pagado(9, 2026), pagado(10, 2026)]),
      now: dia(2027, 1, 5),
      pausas: [{ desde: dia(2026, 10, 20), hasta: dia(2026, 12, 15) }],
    });
    expect(mes).toEqual({ month: 1, year: 2027 });
  });
});
