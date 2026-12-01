import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MonthlyPayment } from '@foody/types';
import PaymentCard from './PaymentCard';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

/**
 * «Agrega en cada tarjeta cuánto tengo que hacer diariamente para llegar a la
 * meta de cada una.»
 *
 * La cuenta vive en lib/apartar-al-dia.ts; aquí se prueba dónde sale y dónde
 * no. Importes inventados: este repo es público.
 */
const HOY = new Date(2026, 11, 1, 12); // 1 de diciembre de 2026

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
    amount: 300.1,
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

describe('PaymentCard — cuánto juntar al día', () => {
  it('un pago pendiente dice cuánto juntar cada día hasta que vence', () => {
    montar();
    expect(screen.getByText('🎯 USD 150.05 al día')).toBeInTheDocument();
  });

  it('va pegada a su plazo, y el título da la cuenta entera', () => {
    montar();
    const cifra = screen.getByText('🎯 USD 150.05 al día');
    expect(cifra.previousElementSibling).toHaveTextContent('⏰ En 2 días');
    expect(cifra).toHaveAttribute('title', 'USD 300.10 en 2 días');
  });

  it('redondea hacia arriba: con lo que dice, se llega', () => {
    montar({ amount: 18.1, daysUntilDue: 30 });
    expect(screen.getByText('🎯 USD 0.61 al día')).toBeInTheDocument();
  });

  it('lo que quedó sin pagar entra, igual que en el aviso de lo acumulado', () => {
    montar({ amount: 18.1, daysUntilDue: 30, unpaidMonths: [{ month: 11, year: 2026 }] });
    expect(screen.getByText('🚨 Ya llevas acumulado')).toBeInTheDocument();
    const cifra = screen.getByText('🎯 USD 1.21 al día');
    expect(cifra).toHaveAttribute('title', 'USD 36.20 en 30 días');
  });

  it('un importe variable lleva su ≈, como el importe de arriba', () => {
    montar({ amount: 90, daysUntilDue: 15, isVariableAmount: true });
    expect(screen.getByText('🎯 ≈USD 6.00 al día')).toBeInTheDocument();
  });

  it('si vence hoy o ya venció no hay días que repartir', () => {
    montar({ daysUntilDue: 0 });
    expect(screen.getByText('⚡ Vence hoy')).toBeInTheDocument();
    expect(cifras()).toHaveLength(0);
  });

  it('vencido, tampoco: lo dicen «Venció» y lo acumulado', () => {
    montar({ daysUntilDue: -3, unpaidMonths: [{ month: 12, year: 2026 }] });
    expect(cifras()).toHaveLength(0);
  });

  it('lo pagado ya llegó a su meta', () => {
    montar({ isPaidThisMonth: true, daysUntilDue: 33 });
    expect(screen.getByText('✓ Pagado este mes')).toBeInTheDocument();
    expect(cifras()).toHaveLength(0);
  });

  it('lo pospuesto no la lleva: «3 días» se leería como su plazo', () => {
    montar({ snoozedUntil: new Date(HOY.getTime() + 86_400_000).toISOString() });
    expect(screen.getByText('⏸ Pospuesto 3 días')).toBeInTheDocument();
    expect(cifras()).toHaveLength(0);
  });

  it('un recibo de cada varios meses, en un mes que no le toca, sí: es el que se prepara con tiempo', () => {
    montar({
      frequency: 'semiannual',
      anchorMonth: 4,
      isPaidThisMonth: true,
      amount: 492,
      daysUntilDue: 123,
      nextDueDate: '2027-04-03T12:00:00.000Z',
    });
    const cifra = screen.getByText('🎯 USD 4.00 al día');
    expect(cifra.previousElementSibling).toHaveTextContent('🗓️ Vence el 3 abr 2027');
  });

  it('el mismo recibo, ya pagado en su mes, no', () => {
    montar({
      frequency: 'semiannual',
      anchorMonth: 12,
      isPaidThisMonth: true,
      amount: 492,
      daysUntilDue: 184,
      currentRecord: { status: 'paid', amount: 492, actualAmount: null },
    } as Partial<MonthlyPayment>);
    expect(cifras()).toHaveLength(0);
  });
});
