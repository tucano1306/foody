import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MonthlyPayment } from '@foody/types';
import PaymentCard from './PaymentCard';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

/**
 * «Una simple división de la cantidad del pago dividido por los días del mes,
 * como para saber cuánto necesito hacer diario.»
 *
 * La cuenta vive en lib/apartar-al-dia.ts; aquí se prueba que cada tarjeta la
 * enseña, siempre la misma, esté como esté el pago. Importes inventados: este
 * repo es público.
 */
const HOY = new Date(2026, 11, 1, 12); // 1 de diciembre de 2026: 31 días

beforeEach(() => {
  vi.useFakeTimers({ now: HOY, toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
});

function pago(over: Partial<MonthlyPayment> = {}): MonthlyPayment {
  return {
    id: 'p1',
    name: 'Renta',
    amount: 310,
    dueDay: 3,
    category: 'rent',
    currency: 'USD',
    isActive: true,
    isPaidThisMonth: false,
    businessShare: 0,
    daysUntilDue: 2,
    ...over,
  } as MonthlyPayment;
}

function montar(over: Partial<MonthlyPayment> = {}) {
  const noop = () => {};
  render(<PaymentCard payment={pago(over)} onDeleted={noop} onUpdated={noop} onSnoozed={noop} />);
}

const cifras = () => screen.queryAllByText(/al día$/);

describe('PaymentCard — lo que cuesta al día', () => {
  it('el pago entre los días del mes, y el título da la cuenta', () => {
    montar();
    const cifra = screen.getByText('🎯 USD 10.00 al día');
    expect(cifra).toHaveAttribute('title', 'USD 310.00 ÷ 31 días');
  });

  it('al centavo más cercano, como una calculadora', () => {
    montar({ amount: 250.2 });
    expect(screen.getByText('🎯 USD 8.07 al día')).toBeInTheDocument(); // 8.0709…
  });

  it('en un mes de 30 días, entre 30', () => {
    vi.setSystemTime(new Date(2026, 10, 15, 12));
    montar();
    const cifra = screen.getByText('🎯 USD 10.33 al día');
    expect(cifra).toHaveAttribute('title', 'USD 310.00 ÷ 30 días');
  });

  it('es un dato fijo del recibo: no cambia con los días que faltan para el cobro', () => {
    montar({ daysUntilDue: 25 });
    expect(screen.getByText('🎯 USD 10.00 al día')).toBeInTheDocument();
  });

  it('sale también en lo pagado, lo pospuesto, lo que vence hoy y lo vencido', () => {
    const casos: Partial<MonthlyPayment>[] = [
      { id: 'pagado', isPaidThisMonth: true, daysUntilDue: 33 },
      { id: 'pospuesto', snoozedUntil: new Date(HOY.getTime() + 86_400_000).toISOString() },
      { id: 'hoy', daysUntilDue: 0 },
      { id: 'vencido', daysUntilDue: -3 },
    ];
    for (const caso of casos) montar(caso);
    expect(screen.getAllByText('🎯 USD 10.00 al día')).toHaveLength(casos.length);
  });

  it('lo atrasado no entra: es la división del recibo, y lo acumulado tiene su propio aviso', () => {
    montar({ daysUntilDue: -3, unpaidMonths: [{ month: 11, year: 2026 }] });
    expect(screen.getByText('🚨 Ya llevas acumulado')).toBeInTheDocument();
    expect(screen.getByText('🎯 USD 10.00 al día')).toBeInTheDocument();
  });

  it('un importe variable lleva su ≈, como el importe de arriba', () => {
    montar({ amount: 93, isVariableAmount: true });
    expect(screen.getByText('🎯 ≈USD 3.00 al día')).toBeInTheDocument();
  });

  it('un recibo de cada varios meses, por su parte mensual', () => {
    montar({
      frequency: 'semiannual',
      anchorMonth: 4,
      isPaidThisMonth: true,
      amount: 480,
      daysUntilDue: 123,
      nextDueDate: '2027-04-03T12:00:00.000Z',
    });
    // $480 cada 6 meses = $80 al mes; 8000 ¢ ÷ 31 = 258.06.
    const cifra = screen.getByText('🎯 USD 2.58 al día');
    expect(cifra).toHaveAttribute('title', 'USD 80.00 ÷ 31 días');
  });

  it('sin importe no hay nada que dividir', () => {
    montar({ amount: 0, isVariableAmount: true });
    expect(cifras()).toHaveLength(0);
  });
});
