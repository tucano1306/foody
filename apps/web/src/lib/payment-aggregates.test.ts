import { describe, it, expect } from 'vitest';
import {
  buildPaymentAggregates,
  formatMonthShort,
  listUnpaidMonths,
  mesDelCiclo,
  mesQueSalda,
  monthKey,
  type PaidRecordInput,
} from './payment-aggregates';
import { isDueInMonth, PAYMENT_FREQUENCIES } from './payment-frequency';

// Fixed "now" so the tests are deterministic regardless of when they run.
// 2026-07-09 (July), due day 5 already passed this month.
const NOW = new Date(2026, 6, 9);

function paid(month: number, year: number, amount = 18, actualAmount: number | null = null): PaidRecordInput {
  return { month, year, amount, actualAmount, paidAt: new Date(year, month - 1, 6).toISOString() };
}

describe('listUnpaidMonths', () => {
  it('collects every due-passed month without a paid record, oldest first', () => {
    // Created in May 2026, due day 5, nothing paid → May, June and July owe.
    const out = listUnpaidMonths(new Date(2026, 4, 1), 5, new Set(), NOW);
    expect(out).toEqual([
      { month: 5, year: 2026 },
      { month: 6, year: 2026 },
      { month: 7, year: 2026 },
    ]);
  });

  it('excludes the current month while its due day has not passed', () => {
    // Due day 20: July 20 is still ahead of July 9 → only May and June owe.
    const out = listUnpaidMonths(new Date(2026, 4, 1), 20, new Set(), NOW);
    expect(out).toEqual([
      { month: 5, year: 2026 },
      { month: 6, year: 2026 },
    ]);
  });

  it('skips months that were paid', () => {
    const paidKeys = new Set([monthKey(2026, 5), monthKey(2026, 7)]);
    const out = listUnpaidMonths(new Date(2026, 4, 1), 5, paidKeys, NOW);
    expect(out).toEqual([{ month: 6, year: 2026 }]);
  });

  it('returns nothing for a payment created this month before its due day passed', () => {
    const out = listUnpaidMonths(new Date(2026, 6, 1), 20, new Set(), NOW);
    expect(out).toEqual([]);
  });

  it('clamps the due day on short months', () => {
    // Due day 31 in February resolves to Feb 28/29 — must not loop forever.
    const out = listUnpaidMonths(new Date(2026, 1, 1), 31, new Set(), new Date(2026, 2, 5));
    expect(out).toEqual([{ month: 2, year: 2026 }]);
  });
});

describe('buildPaymentAggregates', () => {
  it('accumulates $18 per missed month — two missed months owe $36', () => {
    const aggr = buildPaymentAggregates({
      createdAt: new Date(2026, 4, 1),
      dueDay: 5,
      amount: 18,
      paidRecords: [paid(5, 2026)],
      now: NOW,
    });
    // June + July due-passed and unpaid → 2 × $18 = $36
    expect(aggr.missedMonths).toBe(2);
    expect(aggr.accumulatedDebt).toBe(36);
    expect(aggr.isPaidThisMonth).toBe(false);
  });

  it('sums the all-time paid history preferring the actual amount', () => {
    const aggr = buildPaymentAggregates({
      createdAt: new Date(2026, 3, 1),
      dueDay: 5,
      amount: 18,
      paidRecords: [paid(4, 2026), paid(5, 2026, 18, 20.5), paid(6, 2026)],
      now: NOW,
    });
    expect(aggr.totalPaidAllTime).toBeCloseTo(18 + 20.5 + 18);
    expect(aggr.paidCountAllTime).toBe(3);
    expect(aggr.lastPaidAt).toBe(new Date(2026, 5, 6).toISOString());
  });

  it('flags the current month as paid when its record exists', () => {
    const aggr = buildPaymentAggregates({
      createdAt: new Date(2026, 5, 1),
      dueDay: 5,
      amount: 18,
      paidRecords: [paid(6, 2026), paid(7, 2026)],
      now: NOW,
    });
    expect(aggr.isPaidThisMonth).toBe(true);
    expect(aggr.missedMonths).toBe(0);
    expect(aggr.accumulatedDebt).toBe(0);
  });
});

describe('formatMonthShort', () => {
  it('omits the year for the current year and appends it otherwise', () => {
    expect(formatMonthShort({ month: 5, year: 2026 }, NOW)).toBe('may');
    expect(formatMonthShort({ month: 12, year: 2025 }, NOW)).toBe('dic 25');
  });
});

/**
 * El seguro del coche que se paga cada 6 meses.
 *
 * Antes esta función recorría TODOS los meses, así que un recibo semestral
 * acumulaba cinco atrasos falsos por cada cobro real — y el plan los anunciaba
 * como deuda vencida.
 */
describe('buildPaymentAggregates — recibos que no son mensuales', () => {
  const CREADO = new Date(2026, 0, 1); // enero 2026
  const AHORA = new Date(2026, 7, 20); // 20 de agosto de 2026

  it('un semestral solo puede deber los meses en que toca', () => {
    const aggr = buildPaymentAggregates({
      createdAt: CREADO,
      dueDay: 15,
      amount: 900,
      paidRecords: [],
      now: AHORA,
      frequency: 'semiannual',
      anchorMonth: 3, // marzo y septiembre
    });

    // De enero a agosto solo venció marzo. Septiembre aún no ha llegado.
    expect(aggr.unpaidMonths).toEqual([{ month: 3, year: 2026 }]);
    expect(aggr.missedMonths).toBe(1);
    expect(aggr.accumulatedDebt).toBe(900);
  });

  it('el mismo recibo como mensual acumularía ocho atrasos', () => {
    // El contraste que justifica todo esto: de enero a agosto, todos los días
    // 15 ya pasaron. Ocho atrasos falsos por un recibo que solo venció una vez.
    const aggr = buildPaymentAggregates({
      createdAt: CREADO,
      dueDay: 15,
      amount: 900,
      paidRecords: [],
      now: AHORA,
    });
    expect(aggr.missedMonths).toBe(8);
  });

  it('agosto no es mes de cobro: cuenta como al día', () => {
    const aggr = buildPaymentAggregates({
      createdAt: CREADO,
      dueDay: 15,
      amount: 900,
      paidRecords: [{ month: 3, year: 2026, amount: 900, actualAmount: null, paidAt: null }],
      now: AHORA,
      frequency: 'semiannual',
      anchorMonth: 3,
    });
    // No hay nada que pagar este mes, así que no se enseña como pendiente.
    expect(aggr.isPaidThisMonth).toBe(true);
    expect(aggr.missedMonths).toBe(0);
  });

  it('en el mes que SÍ toca, sin registro, sigue pendiente', () => {
    const enMarzo = new Date(2026, 2, 20); // 20 de marzo, ya pasó el día 15
    const aggr = buildPaymentAggregates({
      createdAt: CREADO,
      dueDay: 15,
      amount: 900,
      paidRecords: [],
      now: enMarzo,
      frequency: 'semiannual',
      anchorMonth: 3,
    });
    expect(aggr.isPaidThisMonth).toBe(false);
  });

  it('sin frecuencia se comporta como siempre: mensual', () => {
    // Todo lo que ya estaba guardado no tiene frecuencia y no puede cambiar.
    const conDefecto = buildPaymentAggregates({
      createdAt: CREADO, dueDay: 15, amount: 100, paidRecords: [], now: AHORA,
    });
    const explicito = buildPaymentAggregates({
      createdAt: CREADO, dueDay: 15, amount: 100, paidRecords: [], now: AHORA, frequency: 'monthly',
    });
    expect(conDefecto.missedMonths).toBe(explicito.missedMonths);
  });
})

/**
 * A qué mes va un «Pagado». La ruta contaba los atrasos como si todo fuera
 * mensual: un semestral pagado en su mes caía en el mes más antiguo «sin
 * pagar» de los que no le tocan, y su mes de cobro seguía pendiente.
 */
describe('mesQueSalda — a qué mes va un «Pagado»', () => {
  const pagados = (...meses: [number, number][]) => new Set(meses.map(([m, y]) => monthKey(y, m)));
  // Un seguro semestral (octubre y abril, día 12) que antes fue mensual: por
  // eso tiene registros de agosto y septiembre, meses que ya no le tocan.
  const SEMESTRAL = { createdAt: new Date(2026, 7, 20), dueDay: 12, frequency: 'semiannual' as const, anchorMonth: 10 };
  const HISTORIA = pagados([8, 2026], [9, 2026], [10, 2026]);

  it('en su mes, antes del día de cobro, va a ese mes', () => {
    expect(mesQueSalda({ ...SEMESTRAL, paidKeys: HISTORIA, now: new Date(2027, 3, 5) })).toEqual({ month: 4, year: 2027 });
  });

  it('contado como mensual iría a noviembre, un mes que no le toca', () => {
    expect(mesQueSalda({ createdAt: SEMESTRAL.createdAt, dueDay: 12, paidKeys: HISTORIA, now: new Date(2027, 3, 5) }))
      .toEqual({ month: 11, year: 2026 });
  });

  it('pasado el día sin pagar, sigue yendo a su mes', () => {
    expect(mesQueSalda({ ...SEMESTRAL, paidKeys: HISTORIA, now: new Date(2027, 3, 20) })).toEqual({ month: 4, year: 2027 });
  });

  it('con un cobro atrasado, primero el atrasado', () => {
    // Abril quedó sin pagar: en mayo, el pago salda abril.
    expect(mesQueSalda({ ...SEMESTRAL, paidKeys: HISTORIA, now: new Date(2027, 4, 3) })).toEqual({ month: 4, year: 2027 });
  });

  it('en un mes que no le toca y sin atrasos, es el próximo cobro, por adelantado', () => {
    expect(mesQueSalda({ ...SEMESTRAL, paidKeys: HISTORIA, now: new Date(2026, 11, 1) })).toEqual({ month: 4, year: 2027 });
  });

  it('los mensuales siguen igual: el atraso más antiguo o, si no hay, este mes', () => {
    const MENSUAL = { createdAt: new Date(2026, 0, 1), dueDay: 5 };
    const ahora = new Date(2026, 3, 2);
    expect(mesQueSalda({ ...MENSUAL, paidKeys: pagados([1, 2026], [3, 2026]), now: ahora })).toEqual({ month: 2, year: 2026 });
    expect(mesQueSalda({ ...MENSUAL, paidKeys: pagados([1, 2026], [2, 2026], [3, 2026]), now: ahora }))
      .toEqual({ month: 4, year: 2026 });
  });

  it('barrido: con cualquier frecuencia y ancla, nunca cae en un mes que no le toca', () => {
    const fallos: string[] = [];
    for (const frequency of PAYMENT_FREQUENCIES) {
      for (let anchorMonth = 1; anchorMonth <= 12; anchorMonth++) {
        for (let i = 0; i < 24; i++) {
          const now = new Date(2026, i, 20);
          // Sin nada pagado sale por los atrasos; con todo pagado, por el mes del ciclo.
          const todo = new Set<string>();
          for (let j = 0; j <= i + 12; j++) todo.add(monthKey(2026 + Math.floor(j / 12), (j % 12) + 1));
          for (const paidKeys of [new Set<string>(), todo]) {
            const r = mesQueSalda({ createdAt: new Date(2026, 0, 1), dueDay: 10, paidKeys, now, frequency, anchorMonth });
            if (!isDueInMonth(frequency, anchorMonth, r.month)) {
              fallos.push(`${frequency} ancla ${anchorMonth}, ${now.toDateString()}: ${r.month}/${r.year}`);
            }
          }
        }
      }
    }
    expect(fallos.slice(0, 10)).toEqual([]);
  });
});

describe('mesDelCiclo — lo que deshace «Desmarcar»', () => {
  it('un mensual: siempre este mes', () => {
    expect(mesDelCiclo(new Date(2026, 11, 1))).toEqual({ month: 12, year: 2026 });
  });

  it('en su mes de cobro: este mes', () => {
    expect(mesDelCiclo(new Date(2026, 9, 20), 'semiannual', 10)).toEqual({ month: 10, year: 2026 });
  });

  it('fuera de su mes: el próximo mes de cobro, aunque sea del año siguiente', () => {
    expect(mesDelCiclo(new Date(2026, 11, 1), 'semiannual', 10)).toEqual({ month: 4, year: 2027 });
    expect(mesDelCiclo(new Date(2026, 2, 15), 'annual', 2)).toEqual({ month: 2, year: 2027 });
  });
});

/**
 * `cicloPagado`: si el mes del ciclo en curso ya tiene su pago. Fuera de su
 * mes, un semestral cuenta como al día (`isPaidThisMonth`) tenga o no pagado
 * su próximo cobro; esto es lo que lo distingue, y la hoja de detalle lo usa
 * para ofrecer «Pagar por adelantado» o «Desmarcar».
 */
describe('buildPaymentAggregates — cicloPagado', () => {
  const SEMESTRAL = { createdAt: new Date(2026, 7, 20), dueDay: 14, amount: 90, frequency: 'semiannual' as const, anchorMonth: 4 };
  const DIC_1 = new Date(2026, 11, 1, 12);

  it('un semestral fuera de su mes: al día, y sin el próximo cobro pagado', () => {
    const a = buildPaymentAggregates({ ...SEMESTRAL, paidRecords: [paid(10, 2026, 90)], now: DIC_1 });
    expect(a).toMatchObject({ isPaidThisMonth: true, cicloPagado: false });
  });

  it('con abril pagado por adelantado, el ciclo cuenta como pagado', () => {
    const a = buildPaymentAggregates({ ...SEMESTRAL, paidRecords: [paid(10, 2026, 90), paid(4, 2027, 90)], now: DIC_1 });
    expect(a).toMatchObject({ isPaidThisMonth: true, cicloPagado: true });
  });

  it('en su mes de cobro es lo mismo que isPaidThisMonth', () => {
    const abril = new Date(2027, 3, 20, 12);
    const sin = buildPaymentAggregates({ ...SEMESTRAL, paidRecords: [paid(10, 2026, 90)], now: abril });
    const con = buildPaymentAggregates({ ...SEMESTRAL, paidRecords: [paid(10, 2026, 90), paid(4, 2027, 90)], now: abril });
    expect(sin).toMatchObject({ isPaidThisMonth: false, cicloPagado: false });
    expect(con).toMatchObject({ isPaidThisMonth: true, cicloPagado: true });
  });

  it('un mensual: es el mes en curso, y el del mes pasado no cuenta', () => {
    const base = { createdAt: new Date(2026, 7, 20), dueDay: 14, amount: 40 };
    expect(buildPaymentAggregates({ ...base, paidRecords: [paid(11, 2026, 40)], now: DIC_1 }).cicloPagado).toBe(false);
    expect(buildPaymentAggregates({ ...base, paidRecords: [paid(12, 2026, 40)], now: DIC_1 }).cicloPagado).toBe(true);
  });
});
