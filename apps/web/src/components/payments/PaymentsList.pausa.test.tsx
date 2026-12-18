import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MonthlyPayment } from '@foody/types';
import PaymentsList from './PaymentsList';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

/**
 * «Colocarle a un pago pausa y que no cuente más para los cálculos de los
 * gastos mensuales.» El recibo en pausa sigue en la pantalla, en su sección,
 * pero fuera de todas las cuentas del mes. Lo ya pagado sigue en la historia.
 *
 * Nombres e importes inventados: el repo es público.
 */

function payment(over: Partial<MonthlyPayment>): MonthlyPayment {
  return {
    id: 'p',
    name: 'Pago',
    amount: 100,
    dueDay: 3,
    category: 'other',
    currency: 'USD',
    isActive: true,
    isPaidThisMonth: false,
    daysUntilDue: 10,
    snoozedUntil: null,
    businessShare: 0,
    ...over,
  } as MonthlyPayment;
}

const ACTIVOS = [
  payment({ id: 'renta', name: 'Renta', amount: 2000, isPaidThisMonth: true, daysUntilDue: 30 }),
  payment({ id: 'coche', name: 'Coche', amount: 845, daysUntilDue: 1 }),
  payment({ id: 'permiso', name: 'Permiso', amount: 500, daysUntilDue: -12 }),
  payment({ id: 'luz', name: 'Luz', amount: 80, daysUntilDue: 20 }),
];
/** Pausado: vencería mañana, debe dos meses de antes y ya se le pagaron $300. */
const GIMNASIO = payment({
  id: 'gym',
  name: 'Gimnasio',
  amount: 60,
  daysUntilDue: 1,
  pausedAt: '2026-11-20T12:00:00.000Z',
  unpaidMonths: [{ month: 9, year: 2026 }, { month: 10, year: 2026 }],
  missedMonths: 2,
  accumulatedDebt: 120,
  totalPaidAllTime: 300,
  paidCountAllTime: 5,
});

const tablero = () => screen.getByRole('region', { name: /Pagos de/ });
const seccionEnPausa = () => screen.getByRole('region', { name: 'En pausa' });

describe('PaymentsList — un recibo en pausa', () => {
  it('no suma en el mes: el total y lo que falta son los de los demás', () => {
    render(<PaymentsList initialPayments={[...ACTIVOS, GIMNASIO]} />);
    expect(tablero()).toHaveTextContent('de $3,425.00');
    const porPagar = within(tablero()).getByRole('button', { name: /Por pagar/ });
    expect(porPagar).toHaveTextContent('$1,425.00');
    expect(porPagar).toHaveTextContent('3 pagos');
  });

  it('no entra en la agenda aunque venciera mañana', () => {
    render(<PaymentsList initialPayments={[...ACTIVOS, GIMNASIO]} />);
    expect(within(tablero()).queryByText('Gimnasio')).toBeNull();
  });

  it('sale en su sección «En pausa», con su tarjeta', () => {
    render(<PaymentsList initialPayments={[...ACTIVOS, GIMNASIO]} />);
    expect(screen.getByRole('heading', { name: 'En pausa' })).toBeInTheDocument();
    expect(within(seccionEnPausa()).getByRole('button', { name: /Gimnasio/ })).toHaveTextContent(/⏸ En pausa desde/);
    // Y no se repite en las de este mes.
    expect(screen.getAllByRole('button', { name: /Gimnasio/ })).toHaveLength(1);
  });

  it('sus atrasos de antes de pausar no suben el acumulado de arriba', () => {
    render(<PaymentsList initialPayments={[...ACTIVOS, GIMNASIO]} />);
    expect(screen.queryByText(/Ya llevas .* acumulado/)).toBeNull();
  });

  it('lo que ya se le pagó sigue en «Pagado a la fecha»', () => {
    render(<PaymentsList initialPayments={[...ACTIVOS, GIMNASIO]} />);
    const historia = screen.getByRole('button', { name: /Pagado a la fecha/ });
    expect(historia).toHaveTextContent('$300.00');
    expect(historia).toHaveTextContent('5 pagos registrados en total');
  });

  it('las pestañas Personal / Negocio no lo cuentan: con el único del negocio en pausa, no salen', () => {
    render(<PaymentsList initialPayments={[...ACTIVOS, { ...GIMNASIO, businessShare: 100 }]} />);
    // Las pestañas son los botones con aria-pressed; la tarjeta en pausa
    // sigue diciendo «🏢 Negocio», que es lo que es.
    const pestanas = screen.queryAllByRole('button', { name: /Negocio/ }).filter((b) => b.hasAttribute('aria-pressed'));
    expect(pestanas).toEqual([]);
  });

  it('con todo en pausa no hay tablero ni «Al día», pero tampoco la pantalla de lista vacía', () => {
    render(<PaymentsList initialPayments={[GIMNASIO]} />);
    expect(screen.queryByRole('region', { name: /Pagos de/ })).toBeNull();
    expect(screen.queryByText('Al día')).toBeNull();
    expect(screen.getByRole('heading', { name: 'En pausa' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Renta/ })).toBeNull();
  });
});
