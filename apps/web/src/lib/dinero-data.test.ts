import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ sql: vi.fn() }));

import { ingresosDe, tarjetasDe } from './dinero-data';
import type { DebtWithProjection } from './debt-data';

const deuda = (d: Partial<DebtWithProjection> & { interes?: number }) => ({
  id: 'a', name: 'Compras 2741', kind: 'credit_card', issuer: 'Banco', accountLast4: '2741', currency: 'USD',
  currentBalance: 300, creditLimit: 5000, cardGroup: 'g1', statementDay: 5, dueDay: 2, rate: 20, ratePeriod: 'annual_nominal',
  promoEndsOn: null, rateAfterPromo: null, promoKind: 'cero', linkedPaymentId: null,
  breakdown: { principalOwed: 300, interestOwed: 0, feesOwed: 0 },
  projection: { monthlyInterest: d.interes ?? 5, installment: 50 },
  ...d,
}) as unknown as DebtWithProjection;

const estado = { cardGroup: 'g1', closingDate: '2026-06-05', minimumDue: 90, dueDate: '2026-07-02', newBalance: 1, paidSinceClosing: 30 };

describe('tarjetasDe', () => {
  const debts = [
    deuda({}),
    deuda({ id: 'b', name: 'Promo 2741', currentBalance: 1000, creditLimit: null, rate: 0, promoEndsOn: '2026-08-01', rateAfterPromo: 24, interes: 0 }),
  ];
  it('junta los saldos de una tarjeta y dice lo que falta del mínimo', () => {
    const [t] = tarjetasDe({ debts, cardStatements: { g1: estado } }, '2026-06-20');
    expect(t).toMatchObject({ saldo: 1300, limite: 5000, falta: 60, vence: '2026-07-02', estimado: false, apr: 24 });
    expect(t.promos).toEqual([{ saldo: 1000, fin: '2026-08-01', interesMes: 20 }]);
  });
  it('con un estado viejo no arrastra su mínimo: lo estima y lo dice', () => {
    const [t] = tarjetasDe({ debts, cardStatements: { g1: { ...estado, closingDate: '2026-04-05', minimumDue: 140 } } }, '2026-06-20');
    expect(t.estimado).toBe(true);
    expect(t.sinCuadrar).toBe('2026-06-05');
    expect(t.falta).not.toBe(124);
  });
  it('una tarjeta en cero sigue contando su línea y no pide nada', () => {
    const [t] = tarjetasDe({ debts: [deuda({ currentBalance: 0 })] }, '2026-06-20');
    expect(t).toMatchObject({ saldo: 0, limite: 5000, falta: 0 });
  });
});

describe('ingresosDe', () => {
  const i = (x: object) => ({ id: '1', name: 'Taller', amount: 100, frequency: 'one_time' as const, isActive: true, note: null, ...x });
  it('suma los cheques del mismo pagador y solo los del año', () => {
    const r = ingresosDe([i({ receivedOn: '2026-02-01' }), i({ name: 'taller ', receivedOn: '2026-03-01' }), i({ receivedOn: '2025-03-01' })], '2026', '2026-06-20');
    expect(r).toEqual([{ nombre: 'Taller', total: 200, negocio: 0 }]);
  });
  it('un acumulado entra tal cual, y un sueldo desde que se registró', () => {
    expect(ingresosDe([i({ frequency: 'ytd', amount: 5000, asOf: '2026-04-01' })], '2026', '2026-06-20')[0].total).toBe(5000);
    expect(ingresosDe([i({ frequency: 'monthly', amount: 1000, receivedOn: '2026-05-03' })], '2026', '2026-06-20')[0].total).toBe(2000);
  });
});
