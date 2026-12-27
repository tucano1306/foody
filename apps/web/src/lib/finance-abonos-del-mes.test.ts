import { describe, expect, it } from 'vitest';
import {
  buildFinancePlan,
  personalOnlyInput,
  type CreditInput,
  type FinanceGoal,
  type PlanInput,
} from './finance-engine';
import { itemizeScope } from './scope-items';

/**
 * Lo que ya salió este mes hacia tarjetas y metas tiene que restar.
 *
 * El Plan solo restaba la cuota que toca: abonar bajaba el saldo, con él la
 * cuota, y lo libre SUBÍA justo después de soltar el dinero.
 */
const now = new Date(2026, 11, 10, 12);

const tarjeta = (extra: Partial<CreditInput> = {}): CreditInput => ({
  id: 'c1', name: 'Tarjeta', balance: 5000, installment: 500, minimumPayment: 50, monthlyInterest: 0,
  monthsToPayoff: 10, neverPaysOff: false, dueDay: 22, ...extra,
});
const meta = (extra: Partial<FinanceGoal> = {}): FinanceGoal => ({
  id: 'g1', name: 'Viaje', emoji: '✈️', kind: 'trip', targetAmount: 1200, savedAmount: 0, targetDate: null,
  priority: 1, monthlyOverride: null, status: 'active', note: null, createdAt: '2026-01-01T00:00:00.000Z', ...extra,
});
const plan = (extra: Partial<PlanInput> = {}) =>
  buildFinancePlan({
    incomes: [{ id: 'i', name: 'Sueldo', amount: 3000, frequency: 'monthly', isActive: true, note: null }],
    goals: [], fixedPayments: [], groceriesMonthly: 0, groceriesSource: 'none', groceriesSpentThisMonth: 0, now, ...extra,
  });

describe('abonos a tarjetas', () => {
  it('abonar la cuota no cambia lo que queda para metas', () => {
    const antes = plan({ credits: [tarjeta()] });
    const despues = plan({ credits: [tarjeta({ balance: 4500, installment: 450, paidThisMonth: 500 })] });
    expect(antes.cashFlow.goalsBudget).toBe(2500);
    expect(despues.cashFlow.goalsBudget).toBe(2500);
    expect(despues.cashFlow.creditPaid).toBe(500);
  });

  it('abonar de más resta lo abonado, no la cuota', () => {
    const { cashFlow } = plan({ credits: [tarjeta({ balance: 3735, installment: 373.5, paidThisMonth: 1265 })] });
    expect(cashFlow.afterObligations).toBe(3000 - 1265);
    expect(cashFlow.creditPlanExtra).toBe(0);
  });

  it('liquidar una tarjeta resta lo que costó liquidarla', () => {
    const { cashFlow } = plan({ settledCredits: [{ id: 'c1', name: 'Tarjeta', paidThisMonth: 500 }] });
    expect(cashFlow.afterObligations).toBe(2500);
    expect(cashFlow.available).toBe(2500);
  });

  it('liquidar antes no baja la salud ni cuenta como un mes que no cierra', () => {
    const p = plan({ settledCredits: [{ id: 'c1', name: 'Tarjeta', paidThisMonth: 3500 }] });
    expect(p.healthScore).toBe(100);
    expect(p.advice.map((a) => a.id)).not.toContain('negative-flow');
    expect(p.advice.find((a) => a.id === 'plan-exceeds-month')?.title).toContain('$500');
  });

  it('la cuota que cobra un recibo no resta también su abono', () => {
    const { cashFlow } = plan({
      fixedPayments: [{ id: 'p', name: 'Auto', amount: 500, dueDay: 5, isPaidThisMonth: true, missedMonths: 0, accumulatedDebt: 0 }],
      credits: [tarjeta({ linkedPaymentId: 'p', paidThisMonth: 500 })],
    });
    expect(cashFlow.afterObligations).toBe(2500);
  });

  it('con el negocio fuera, su parte de lo abonado también sale', () => {
    const input: PlanInput = {
      incomes: [{ id: 'i', name: 'Sueldo', amount: 3000, frequency: 'monthly', isActive: true, note: null }],
      goals: [], fixedPayments: [], groceriesMonthly: 0, groceriesSource: 'none', groceriesSpentThisMonth: 0, now,
      credits: [tarjeta({ balance: 4500, installment: 450, paidThisMonth: 500, businessShare: 50 })],
      settledCredits: [{ id: 'c2', name: 'Otra', paidThisMonth: 200, businessShare: 100 }],
    };
    expect(buildFinancePlan(personalOnlyInput(input)).cashFlow.creditPaid).toBe(250);
    const { scopes, cashFlow } = buildFinancePlan(input);
    expect(scopes.personal.creditPayments + scopes.business.creditPayments).toBeCloseTo(cashFlow.creditPayments, 2);
    // Y el desglose que se abre al tocar cada lado suma lo mismo.
    const lineas = itemizeScope({
      incomes: [], fixedPayments: [], credits: input.credits ?? [], settledCredits: input.settledCredits,
      groceriesMonthly: 0, groceriesBusinessShare: 0, otherExpensesMonthly: 0, otherBusinessShare: 0, now,
    }, 'business');
    expect(lineas.expenses).toBeCloseTo(scopes.business.creditPayments, 2);
  });
});

describe('aportes a metas', () => {
  it('lo aportado este mes no se vuelve a ofrecer', () => {
    const antes = plan({ goals: [meta()] });
    const despues = plan({ goals: [meta({ savedAmount: 100, contributedThisMonth: 100 })] });
    expect(antes.cashFlow.unallocated).toBe(2900);
    expect(despues.cashFlow.unallocated).toBe(2900);
    expect(despues.goals[0].allocatedMonthly).toBe(100);
  });

  it('aportar de más sale de lo que quedaba sin asignar', () => {
    const { cashFlow } = plan({ goals: [meta({ savedAmount: 1000, contributedThisMonth: 1000 })] });
    expect(cashFlow.unallocated).toBe(2000);
    expect(cashFlow.allocatedToGoals).toBe(1000);
  });

  it('la meta que se completó este mes también cuenta', () => {
    const { cashFlow } = plan({ goals: [meta({ savedAmount: 1200, contributedThisMonth: 1200, status: 'done' })] });
    expect(cashFlow.unallocated).toBe(1800);
    expect(cashFlow.allocatedToGoals).toBe(1200);
  });

  it('un aporte fijo nunca aparta más de lo que falta', () => {
    const { goals, cashFlow } = plan({ goals: [meta({ savedAmount: 1150, monthlyOverride: 300 })] });
    expect(goals[0].allocatedMonthly).toBe(50);
    expect(cashFlow.unallocated).toBe(2950);
  });
});
