import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MonthlyPayment } from '@foody/types';
import PaymentCard from './PaymentCard';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/fx', () => ({ confettiRain: vi.fn() }));
vi.mock('@/lib/sound', () => ({ playSound: vi.fn() }));

/**
 * La hoja de un recibo de cada varios meses en un mes que no le toca. Antes
 * decía «Pagado este mes» con un «Desmarcar» que no hacía nada. Ahora dice
 * «No toca este mes» y ofrece pagar el próximo cobro por adelantado; si ya
 * está pagado, lo dice («Abril 2027 pagado por adelantado») y es lo que
 * «Desmarcar» quita.
 *
 * Nombres e importes inventados: el repo es público.
 */
const HOY = new Date(2026, 11, 1, 12); // 1 de diciembre de 2026: no le toca

type Llamada = { url: string; method: string };
let llamadas: Llamada[] = [];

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
  llamadas = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    llamadas.push({ url, method });
    // El servidor apunta el pago en el mes que salda (mesQueSalda): sin
    // atrasos, el próximo cobro; con atrasos, el más antiguo.
    if (method === 'POST') return { ok: true, json: async () => ({ targetMonth: 4, targetYear: 2027 }) };
    if (method === 'DELETE') return { ok: true, json: async () => ({ removed: true, amount: 40 }) };
    return { ok: true, json: async () => [] };
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Un seguro de cada 6 meses, en abril y octubre, día 12. Al día en diciembre. */
function seguro(over: Partial<MonthlyPayment> = {}): MonthlyPayment {
  return {
    id: 'p1',
    name: 'Seguro',
    amount: 40,
    dueDay: 12,
    category: 'insurance',
    currency: 'USD',
    isActive: true,
    frequency: 'semiannual',
    anchorMonth: 4,
    paymentMethod: 'cash',
    isPaidThisMonth: true,
    cicloPagado: false,
    unpaidMonths: [],
    missedMonths: 0,
    accumulatedDebt: 0,
    businessShare: 0,
    daysUntilDue: 132,
    nextDueDate: new Date(2027, 3, 12, 12).toISOString(),
    totalPaidAllTime: 120,
    paidCountAllTime: 3,
    ...over,
  } as MonthlyPayment;
}

function abrirHoja(over: Partial<MonthlyPayment> = {}) {
  const onUpdated = vi.fn();
  render(<PaymentCard payment={seguro(over)} onDeleted={() => {}} onUpdated={onUpdated} onSnoozed={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: /Seguro/ }));
  return onUpdated;
}

async function modalAbierto() {
  await waitFor(() => expect(screen.getByText('Registrar pago').closest('dialog')).toHaveAttribute('open'));
}

describe('PaymentCard — un recibo de cada varios meses fuera de su mes', () => {
  it('sin pagar por adelantado: «No toca este mes» y el botón abre el pago del próximo cobro', async () => {
    abrirHoja();
    expect(await screen.findByText('No toca este mes')).toBeInTheDocument();
    expect(screen.queryByText('Pagado este mes')).not.toBeInTheDocument();
    expect(screen.queryByText('🚨 Acumulado')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '✓ Pagar por adelantado' }));
    await modalAbierto();
    // El modal dice el mes donde el servidor lo apunta, no diciembre.
    expect(screen.getByText(/Se registrará para/).textContent).toBe('Se registrará para Abril 2027');
    expect(llamadas.some((l) => l.method === 'DELETE')).toBe(false);
  });

  it('al confirmar, la hoja lo da por pagado por adelantado y ofrece desmarcarlo', async () => {
    const onUpdated = abrirHoja();
    fireEvent.click(await screen.findByRole('button', { name: '✓ Pagar por adelantado' }));
    await modalAbierto();
    fireEvent.click(screen.getByRole('button', { name: '✓ Confirmar pago' }));

    await waitFor(() => expect(onUpdated).toHaveBeenCalled());
    const queda = onUpdated.mock.calls[0][0] as MonthlyPayment;
    expect(queda).toMatchObject({ cicloPagado: true, isPaidThisMonth: true, unpaidMonths: [], totalPaidAllTime: 160 });
    expect(llamadas.filter((l) => l.method === 'POST').map((l) => l.url)).toEqual(['/api/payments/p1/mark-paid']);
    expect(await screen.findByText('Abril 2027 pagado por adelantado')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '↩ Desmarcar como pagado' })).toBeInTheDocument();
    // Lo que viene es el cobro siguiente, y para él se aparta: abril ya está.
    expect(queda.daysUntilDue).toBe(315);
    expect(screen.getByText('🗓️ Vence el 12 oct 2027')).toBeInTheDocument();
    expect(screen.getByText('🎯 USD 0.13 al día')).toBeInTheDocument(); // 4000 ¢ / 315 días
  });

  it('ya pagado por adelantado: lo dice, y «Desmarcar» manda el DELETE sin abrir el pago', async () => {
    // Como lo trae el servidor: con abril pagado, el próximo es el 12 de octubre.
    abrirHoja({ cicloPagado: true, daysUntilDue: 315, nextDueDate: new Date(2027, 9, 12, 12).toISOString() });
    expect(await screen.findByText('Abril 2027 pagado por adelantado')).toBeInTheDocument();
    expect(screen.queryByText('No toca este mes')).not.toBeInTheDocument();
    expect(screen.getByText('🗓️ Vence el 12 oct 2027')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '↩ Desmarcar como pagado' }));
    await waitFor(() => expect(llamadas.some((l) => l.method === 'DELETE')).toBe(true));
    expect(screen.getByText('Registrar pago').closest('dialog')).not.toHaveAttribute('open');
    expect(await screen.findByText('No toca este mes')).toBeInTheDocument();
    expect(screen.getByText('🗓️ Vence el 12 abr 2027')).toBeInTheDocument();
  });

  it('con un atraso: lo enseña y el botón salda ese atraso, no el próximo cobro', async () => {
    const atraso = { unpaidMonths: [{ month: 10, year: 2026 }], missedMonths: 1, accumulatedDebt: 40 };
    abrirHoja(atraso);
    expect(await screen.findByText('🚨 Acumulado')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '✓ Pagar por adelantado' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '✓ Pagar octubre 2026' }));
    await modalAbierto();
    expect(screen.getByText(/Se abonará al mes más antiguo pendiente/).textContent).toContain('Octubre 2026');
  });
});

describe('PaymentCard — el mismo recibo en su mes', () => {
  it('sin pagar: pendiente, sin «No toca este mes», y el botón lo marca como pagado', async () => {
    vi.setSystemTime(new Date(2027, 3, 5, 12)); // 5 de abril: le toca el 12
    abrirHoja({ isPaidThisMonth: false, daysUntilDue: 7, nextDueDate: new Date(2027, 3, 12, 12).toISOString() });
    expect(await screen.findByRole('button', { name: '✓ Marcar como pagado' })).toBeInTheDocument();
    expect(screen.queryByText('No toca este mes')).not.toBeInTheDocument();
    expect(screen.queryByText('Pagado este mes')).not.toBeInTheDocument();
  });

  it('pagado: «Pagado este mes» y «Desmarcar», no «por adelantado»', async () => {
    vi.setSystemTime(new Date(2027, 3, 20, 12));
    abrirHoja({
      // En su mes, el del ciclo es este mes: pagado, el ciclo también lo está.
      cicloPagado: true,
      currentRecord: { status: 'paid', amount: 40, actualAmount: null } as MonthlyPayment['currentRecord'],
      daysUntilDue: 175,
      nextDueDate: new Date(2027, 9, 12, 12).toISOString(),
    });
    expect(await screen.findByText('Pagado este mes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '↩ Desmarcar como pagado' })).toBeInTheDocument();
  });
});
