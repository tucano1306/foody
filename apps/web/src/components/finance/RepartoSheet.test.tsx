import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PlanInput } from '@/lib/finance-engine';
import RepartoSheet from './RepartoSheet';

const input: PlanInput = {
  incomes: [], goals: [], credits: [], groceriesMonthly: 0, groceriesSource: 'none', groceriesSpentThisMonth: 0,
  fixedPayments: [
    { id: 'luz', name: 'Luz', amount: 120, dueDay: 1, isPaidThisMonth: false, missedMonths: 1, accumulatedDebt: 120 },
  ],
};

describe('RepartoSheet', () => {
  it('reparte el cheque recién apuntado y se recalcula al cambiar el monto', () => {
    render(<RepartoSheet montoInicial={500} input={input} onClose={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Te sobra$380');

    fireEvent.change(screen.getByLabelText('Cuánto tienes para repartir'), { target: { value: '100' } });
    expect(screen.getByRole('status')).toHaveTextContent('$20');
    expect(screen.getByText('de $120')).toBeInTheDocument();
  });

  it('sin monto enseña lo que hace falta, sin cantar un resultado', () => {
    render(<RepartoSheet montoInicial={0} input={input} onClose={vi.fn()} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('$120')).toBeInTheDocument();
  });
});
