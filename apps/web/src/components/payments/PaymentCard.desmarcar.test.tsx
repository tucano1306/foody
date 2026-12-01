import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MonthlyPayment } from '@foody/types';
import PaymentCard from './PaymentCard';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

/**
 * «↩ Desmarcar como pagado», desde la hoja de detalle. La tarjeta tiene que
 * quedar como la dejará el servidor al recargar: pendiente si este mes toca
 * cobrar y al día si no. Antes quedaba siempre pendiente, y un semestral
 * desmarcado fuera de su mes pedía un pago que no le tocaba.
 *
 * Nombres e importes inventados: el repo es público.
 */
const HOY = new Date(2026, 11, 1, 12); // 1 de diciembre de 2026

let respuestaAlDesmarcar: { removed: boolean; amount: number } = { removed: false, amount: 0 };

beforeAll(() => {
  // jsdom no pinta la capa superior del navegador; basta con que no reviente
  // (el mismo apaño que CommandPalette.test.tsx).
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
});

beforeEach(() => {
  vi.useFakeTimers({ now: HOY, toFake: ['Date'] });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => ({
    ok: true,
    json: async () => (init?.method === 'DELETE' ? respuestaAlDesmarcar : []),
  })));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function pago(over: Partial<MonthlyPayment> = {}): MonthlyPayment {
  return {
    id: 'p1',
    name: 'Seguro',
    amount: 40,
    dueDay: 12,
    category: 'insurance',
    currency: 'USD',
    isActive: true,
    isPaidThisMonth: true,
    businessShare: 0,
    daysUntilDue: 30,
    totalPaidAllTime: 120,
    paidCountAllTime: 3,
    ...over,
  } as MonthlyPayment;
}

async function desmarcar(over: Partial<MonthlyPayment>) {
  const onUpdated = vi.fn();
  render(<PaymentCard payment={pago(over)} onDeleted={() => {}} onUpdated={onUpdated} onSnoozed={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: /Seguro/ }));
  fireEvent.click(await screen.findByRole('button', { name: '↩ Desmarcar como pagado' }));
  await waitFor(() => expect(onUpdated).toHaveBeenCalled());
  return onUpdated.mock.calls[0][0] as MonthlyPayment;
}

describe('PaymentCard — desmarcar', () => {
  it('un mensual vuelve a pendiente y deja de contar el registro quitado', async () => {
    respuestaAlDesmarcar = { removed: true, amount: 40 };
    const queda = await desmarcar({
      currentRecord: { status: 'paid', amount: 40, actualAmount: null } as MonthlyPayment['currentRecord'],
    });
    expect(queda.isPaidThisMonth).toBe(false);
    expect(queda.currentRecord).toBeUndefined();
    expect(queda.totalPaidAllTime).toBe(80);
    expect(screen.getByRole('button', { name: '✅ Pagado' })).toBeInTheDocument();
  });

  it('un semestral fuera de su mes, pagado por adelantado: quita ese pago y sigue al día', async () => {
    respuestaAlDesmarcar = { removed: true, amount: 40 };
    // Abril y octubre; el próximo cobro (abril) ya estaba pagado.
    const queda = await desmarcar({ frequency: 'semiannual', anchorMonth: 4, cicloPagado: true });
    expect(queda.isPaidThisMonth).toBe(true);
    expect(queda.cicloPagado).toBe(false);
    expect(queda.unpaidMonths ?? []).toEqual([]);
    expect(queda.totalPaidAllTime).toBe(80);
    expect(screen.queryByRole('button', { name: '✅ Pagado' })).not.toBeInTheDocument();
    // La hoja vuelve a ofrecer pagarlo por adelantado.
    expect(await screen.findByText('No toca este mes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '✓ Pagar por adelantado' })).toBeInTheDocument();
  });

  it('fuera de su mes, con un pago apuntado este mes (de antes): quita ese y el adelantado se queda', async () => {
    // Antes «Pagado» apuntaba en el mes en curso aunque no tocara; el servidor
    // quita ese primero (ver mark-paid/route.test.ts) y la tarjeta lo imita.
    respuestaAlDesmarcar = { removed: true, amount: 40 };
    const queda = await desmarcar({
      frequency: 'semiannual',
      anchorMonth: 4,
      cicloPagado: true,
      currentRecord: { status: 'paid', amount: 40, actualAmount: null } as MonthlyPayment['currentRecord'],
    });
    expect(queda.currentRecord).toBeUndefined();
    expect(queda.cicloPagado).toBe(true);
    expect(queda.isPaidThisMonth).toBe(true);
    expect(await screen.findByText('Abril 2027 pagado por adelantado')).toBeInTheDocument();
  });
});
