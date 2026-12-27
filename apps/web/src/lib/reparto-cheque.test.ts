import { describe, expect, it } from 'vitest';
import type { CreditInput, FixedPaymentInput, PlanInput } from './finance-engine';
import { proximoCobro } from './payment-aggregates';
import { repartirCheque } from './reparto-cheque';

const now = new Date(2026, 11, 10, 12);
const recibo = (id: string, extra: Partial<FixedPaymentInput> = {}): FixedPaymentInput => ({
  id, name: id, amount: 100, dueDay: 15, isPaidThisMonth: false, missedMonths: 0, accumulatedDebt: 0,
  chargeAmount: 100, nextChargeOn: '2026-12-15', ...extra,
});
const tarjeta = (id: string, extra: Partial<CreditInput> = {}): CreditInput => ({
  id, name: id, balance: 3000, installment: 40, minimumPayment: 40, monthlyInterest: 0,
  monthsToPayoff: 80, neverPaysOff: false, dueDay: 22, ...extra,
});
const input = (extra: Partial<PlanInput> = {}): PlanInput => ({
  incomes: [], goals: [], fixedPayments: [], credits: [], groceriesMonthly: 0, groceriesSource: 'none',
  groceriesSpentThisMonth: 0, ...extra,
});
const claves = (r: ReturnType<typeof repartirCheque>) => r.lineas.map((l) => [l.key, l.recibe]);

describe('repartirCheque', () => {
  it('va por orden: atrasado, por fecha, comida, tarjeta al 0 %, y lo que sobra', () => {
    const r = repartirCheque(800, input({
      fixedPayments: [recibo('luz', { nextChargeOn: '2026-12-28' }), recibo('agua', { nextChargeOn: '2027-01-05', accumulatedDebt: 50 })],
      credits: [tarjeta('visa'), tarjeta('cero', { installment: 300, promoEndsOn: '2027-06-25', rateAfterPromo: 25 })],
      groceriesMonthly: 200, groceriesSpentThisMonth: 100,
    }), now);
    expect(claves(r)).toEqual([
      ['atraso-agua', 50], ['minimo-visa', 40], ['minimo-cero', 40], ['recibo-luz', 100], ['super', 100], ['promo-cero', 260],
    ]);
    expect(r.sobra).toBe(210);
    expect(r.faltaParaPagos).toBe(0);
  });

  it('lo que no alcanza se dice, con su fecha', () => {
    const r = repartirCheque(150, input({
      fixedPayments: [recibo('luz'), recibo('renta', { chargeAmount: 900, nextChargeOn: '2026-12-20' })],
    }), now);
    expect(r.sobra).toBe(0);
    expect(r.faltaParaPagos).toBe(850);
    expect(r.primeraFalta).toEqual({ vence: '2026-12-20', monto: 850 });
  });

  it('lo que falta para el primer vencimiento no incluye lo que vence después', () => {
    const r = repartirCheque(40, input({ fixedPayments: [recibo('luz'), recibo('gas', { nextChargeOn: '2026-12-20' })] }), now);
    expect(r.faltaParaPagos).toBe(160);
    expect(r.primeraFalta).toEqual({ vence: '2026-12-15', monto: 60 });
  });

  it('a fin de mes mira dos semanas: ve la renta del día 1 y la comida de esos días', () => {
    const r = repartirCheque(1000, input({
      fixedPayments: [recibo('renta', { nextChargeOn: '2027-01-01' }), recibo('tarde', { nextChargeOn: '2027-01-20' })],
      groceriesMonthly: 304.375, groceriesSpentThisMonth: 304.375,
    }), new Date(2026, 11, 29, 12));
    expect(r.hasta).toBe('2027-01-12');
    expect(claves(r)).toEqual([['recibo-renta', 100], ['super', 120]]);
  });

  it('un semestral pide el cobro entero, no su parte del mes', () => {
    const r = repartirCheque(1000, input({ fixedPayments: [recibo('seguro', { amount: 100, chargeAmount: 600 })] }), now);
    expect(r.lineas[0].pide).toBe(600);
  });

  it('no pide lo que ya está pagado ni lo que cobra otro', () => {
    const r = repartirCheque(500, input({
      // A tarjeta: sale al abonarla. Con cuota enlazada: ya va en el recibo.
      fixedPayments: [recibo('streaming', { onCreditCard: true }), recibo('auto', { nextChargeOn: '2027-01-15' })],
      credits: [tarjeta('visa', { paidThisMonth: 60 }), tarjeta('coche', { linkedPaymentId: 'auto' })],
    }), now);
    expect(r.lineas).toEqual([]);
    expect(r.sobra).toBe(500);
  });

  it('la última cuota antes del fin del 0 % sale aunque venza el mes que viene', () => {
    const r = repartirCheque(800, input({
      credits: [tarjeta('cero', { balance: 9000, installment: 9000, minimumPayment: 90, promoEndsOn: '2027-01-25', paidThisMonth: 1000 })],
    }), new Date(2026, 11, 26, 12));
    expect(r.lineas).toMatchObject([{ key: 'promo-cero', pide: 9000, recibe: 800 }]);
  });

  it('un mínimo vencido y sin abonar sale como atrasado', () => {
    const r = repartirCheque(100, input({ credits: [tarjeta('visa')] }), new Date(2026, 11, 26, 12));
    expect(r.lineas[0]).toMatchObject({ key: 'minimo-visa', atrasado: true, recibe: 40 });
  });

  it('sin monto enseña lo que hace falta y no reparte nada', () => {
    const r = repartirCheque(Number.NaN, input({ fixedPayments: [recibo('luz')] }), now);
    expect(claves(r)).toEqual([['recibo-luz', 0]]);
    expect(r.sobra).toBe(0);
  });
});

describe('proximoCobro', () => {
  const base = { dueDay: 31, frequency: 'monthly' as const, anchorMonth: null, paidRecords: [] };
  it('es el de este mes hasta que vence, y después el siguiente', () => {
    expect(proximoCobro({ ...base, now: new Date(2026, 10, 30, 12) })).toBe('2026-11-30');
    expect(proximoCobro({ ...base, dueDay: 5, now })).toBe('2027-01-05');
  });
  it('salta lo pagado y los meses que no tocan', () => {
    expect(proximoCobro({ ...base, paidRecords: [{ month: 12, year: 2026 }], now })).toBe('2027-01-31');
    expect(proximoCobro({ ...base, dueDay: 14, frequency: 'semiannual', anchorMonth: 4, now })).toBe('2027-04-14');
  });
});
