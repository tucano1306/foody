import { describe, expect, it } from 'vitest';
import { buildFinancePlan, type CreditInput, type FinanceGoal, type IncomeSource, type PlanInput } from './finance-engine';

/**
 * El Plan del dueño el 24–25 oct 2026, con sus dos metas de la tarjeta 2741
 * (importes cambiados: el repo es público):
 *
 * - «$22,919.44 al mes» para $753 que faltaban al día siguiente: se dividía
 *   entre 1/30 de mes.
 * - La meta de $9,880 pedía $3,144 al mes, y la MISMA deuda ya restaba
 *   $2,470 de cuota en «Libre al mes»: unos $5,600 al mes por una deuda.
 */
const HOY = new Date(2026, 9, 24, 12); // 24 oct 2026

function meta(over: Partial<FinanceGoal>): FinanceGoal {
  return {
    id: 'g',
    name: 'tarjeta 2741 cash rewards',
    emoji: '💳',
    kind: 'debt',
    targetAmount: 935,
    savedAmount: 182,
    targetDate: '2026-10-25',
    priority: 1,
    monthlyOverride: null,
    status: 'active',
    note: null,
    createdAt: '2026-08-18',
    ...over,
  };
}

const unlimited: CreditInput = {
  id: 'unlimited-2741',
  name: 'Unlimited Cash 2741',
  balance: 9880,
  installment: 2470,
  monthlyInterest: 0,
  monthsToPayoff: 4,
  neverPaysOff: false,
};

const sueldo: IncomeSource = { id: 'i', name: 'Sueldo', amount: 8000, frequency: 'monthly', isActive: true, note: null };

function plan(over: Partial<PlanInput>): PlanInput {
  return {
    incomes: [sueldo],
    goals: [],
    fixedPayments: [],
    groceriesMonthly: 0,
    groceriesSource: 'limit',
    groceriesSpentThisMonth: 0,
    now: HOY,
    ...over,
  };
}

describe('menos de un mes por delante', () => {
  it('lo que falta se necesita entero, no multiplicado por 30', () => {
    const [g] = buildFinancePlan(plan({ goals: [meta({})] })).goals;
    expect(g.daysLeft).toBe(1);
    expect(g.requiredMonthly).toBe(753);
  });

  it('el mismo día de la fecha todavía no está vencida', () => {
    const [g] = buildFinancePlan(plan({ goals: [meta({})], now: new Date(2026, 9, 25, 9) })).goals;
    expect(g.daysLeft).toBe(0);
    expect(g.feasibility).not.toBe('overdue');
    expect(g.requiredMonthly).toBe(753);
  });

  it('al día siguiente, sí', () => {
    const [g] = buildFinancePlan(plan({ goals: [meta({})], now: new Date(2026, 9, 26, 9) })).goals;
    expect(g.feasibility).toBe('overdue');
  });

  it('con más de un mes, sigue repartiéndose por meses', () => {
    const [g] = buildFinancePlan(plan({ goals: [meta({ targetAmount: 9880, savedAmount: 275, targetDate: '2027-01-25' })] })).goals;
    expect(g.requiredMonthly).toBeGreaterThan(3000);
    expect(g.requiredMonthly).toBeLessThan(4000);
  });
});

describe('una meta enlazada a una tarjeta se paga con la cuota de la tarjeta', () => {
  const enlazada = meta({ id: 'ene', debtId: 'unlimited-2741', targetAmount: 9880, savedAmount: 0, targetDate: '2027-02-28' });
  const viaje = meta({ id: 'viaje', name: 'Viaje', kind: 'trip', debtId: null, targetAmount: 1200, savedAmount: 0, targetDate: '2027-04-30', priority: 2 });

  it('la cuota es su aporte y no come del dinero libre', () => {
    const p = buildFinancePlan(plan({ goals: [enlazada, viaje], credits: [unlimited] }));
    const ene = p.goals.find((g) => g.goalId === 'ene')!;
    expect(ene.cuotaTarjeta).toBe(2470);
    expect(ene.allocatedMonthly).toBe(2470);
    // El viaje recibe lo suyo: el dinero libre no se lo llevó la tarjeta otra vez.
    const v = p.goals.find((g) => g.goalId === 'viaje')!;
    expect(v.allocatedMonthly).toBe(v.requiredMonthly);
    // Lo que va a metas desde el dinero libre no cuenta la cuota, que ya restó el crédito.
    expect(p.cashFlow.allocatedToGoals).toBe(v.allocatedMonthly);
    expect(p.cashFlow.creditPayments).toBe(2470);
  });

  it('si la cuota alcanza para la fecha, va a tiempo', () => {
    const [g] = buildFinancePlan(plan({ goals: [enlazada], credits: [unlimited] })).goals;
    expect(g.requiredMonthly).toBeLessThanOrEqual(2470);
    expect(g.feasibility).toBe('on_track');
    expect(g.shortfallMonthly).toBe(0);
  });

  it('si no alcanza, lo dice con la cuota de la tarjeta, no con «el plan le aparta»', () => {
    // Hasta el 25 de diciembre caben tres cuotas: a $2,470 no llegan.
    const corta = { ...enlazada, targetDate: '2026-12-25' };
    const p = buildFinancePlan(plan({ goals: [corta], credits: [unlimited] }));
    const [g] = p.goals;
    expect(g.feasibility).toBe('at_risk');
    expect(g.shortfallMonthly).toBeGreaterThan(0);
    const consejo = p.advice.find((a) => a.title.includes('la cuota no llega'));
    expect(consejo?.figures).toContainEqual({ label: 'Cuota de la tarjeta', value: '$2,470 al mes' });
    expect(`${consejo?.title} ${consejo?.body}`).not.toMatch(/aparta/);
    // La cuota se cambia en Deudas: a la meta no se le aporta.
    expect(consejo?.action?.kind).toBe('open_debts');
  });

  it('cuenta las cuotas que caben hasta la fecha, no meses con decimales', () => {
    // Sin día de pago, del 24 de octubre al 25 de enero caben cuatro cuotas
    // (oct, nov, dic y ene), que es como cuenta la estrategia «antes de una
    // fecha» de Deudas.
    // Con meses de 30.44 días eran 3.06 meses y «hacían falta» $3,230: el
    // consejero decía que no llegaba la misma cuota que Deudas calculó para
    // llegar.
    const justa = { ...enlazada, targetDate: '2027-01-25' };
    const p = buildFinancePlan(plan({ goals: [justa], credits: [unlimited] }));
    const [g] = p.goals;
    expect(g.requiredMonthly).toBe(2470);
    expect(g.feasibility).toBe('on_track');
    expect(p.advice.some((a) => a.title.includes('la cuota no llega'))).toBe(false);
  });

  it('con día de pago, cuenta los vencimientos que caben, como la cuota de Deudas', () => {
    // Cifras inventadas. 23 nov, la tarjeta vence el 22 y la meta es para el
    // 25 de enero: quedan 22 dic y 22 ene. La cuota de Deudas reparte entre
    // esos dos, y la meta pide lo mismo.
    const tarjeta: CreditInput = {
      id: 'tc', name: 'Tarjeta', balance: 9000, installment: 4500, monthlyInterest: 0,
      monthsToPayoff: 2, neverPaysOff: false, dueDay: 22,
    };
    const conFecha = meta({ id: 'm', debtId: 'tc', targetAmount: 9000, savedAmount: 0, targetDate: '2027-01-25' });
    const now = new Date(2026, 10, 23, 12);

    const [g] = buildFinancePlan(plan({ goals: [conFecha], credits: [tarjeta], now })).goals;
    expect(g.requiredMonthly).toBe(4500);
    expect(g.feasibility).toBe('on_track');

    // La cuota de tres meses del calendario ya no llega: solo quedan dos pagos.
    const corta = buildFinancePlan(plan({ goals: [conFecha], credits: [{ ...tarjeta, installment: 3000 }], now }));
    expect(corta.goals[0].feasibility).toBe('at_risk');
  });

  it('sin enlazar, sigue pidiendo su propio aporte (y la página ofrece enlazarla)', () => {
    const [g] = buildFinancePlan(plan({ goals: [{ ...enlazada, debtId: null }], credits: [unlimited] })).goals;
    expect(g.cuotaTarjeta).toBeNull();
  });
});
