import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FinancePlanPayload } from '@/lib/finance-data';
import { buildFinancePlan, type PlanInput } from '@/lib/finance-engine';
import { EMPTY_GROCERY_INSIGHT } from '@/lib/grocery-insights';
import { EMPTY_OTHER_SPEND } from '@/lib/other-spend';
import FinancePlanView from './FinancePlanView';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/sound', () => ({ playSound: vi.fn() }));
vi.mock('@/lib/fx', () => ({ confettiRain: vi.fn(), burstAt: vi.fn() }));

function payload(): FinancePlanPayload {
  const payments = [
    { id: 'luz', name: 'Luz', amount: 120, dueDay: 1, isPaidThisMonth: false, missedMonths: 1, accumulatedDebt: 120 },
  ];
  const input: PlanInput = {
    incomes: [], goals: [], fixedPayments: payments, groceriesMonthly: 0, groceriesSource: 'none', groceriesSpentThisMonth: 0,
  };
  return {
    ...buildFinancePlan(input), incomes: [], rawGoals: [], contributions: [], groceries: { ...EMPTY_GROCERY_INSIGHT },
    otherSpend: { ...EMPTY_OTHER_SPEND }, groceriesBusinessShare: 0, otherBusinessShare: 0, duplicateObligations: [],
    history: [], payments, credits: [], settledCredits: [], ahorro: null,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('apuntar un cheque', () => {
  it('al cerrar los ingresos abre el reparto con ese monto', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(payload()), { status: 200 })));
    render(<FinancePlanView initialData={payload()} />);
    fireEvent.click(screen.getAllByRole('button', { name: /^Ingresos$/ })[0]);
    fireEvent.click(screen.getByRole('button', { name: /Un cheque o pago suelto/ }));
    fireEvent.change(screen.getByPlaceholderText('Sueldo'), { target: { value: 'Trabajo' } });
    fireEvent.change(screen.getByPlaceholderText('3000'), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar y cerrar' }));

    await waitFor(() => expect(screen.getByLabelText('Cuánto tienes para repartir')).toHaveValue('500'));
    expect(screen.getByRole('status')).toHaveTextContent('$380');
  });
});
