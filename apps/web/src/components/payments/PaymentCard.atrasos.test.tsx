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
 * Los atrasos se ven aunque el mes en curso esté pagado o no toque.
 *
 * La tarjeta solo los enseñaba sin pagar. Así, un automático con este mes ya
 * cobrado y el anterior sin registrar (pasó con el día 31 en meses cortos) se
 * veía «al día», mientras el total de arriba de la lista sumaba su deuda. Y
 * desde la hoja no había cómo pagarlo: su botón era «Desmarcar».
 *
 * También aquí: lo que se apunta o se borra en el historial de la hoja mueve
 * lo que la hoja dice del mes (pagado, no toca, por adelantado).
 *
 * Nombres e importes inventados: el repo es público.
 */

type Llamada = { url: string; method: string; body?: string };
let llamadas: Llamada[] = [];
let historia: Record<string, unknown>[] = [];
let mesQueSalda = { month: 11, year: 2026 };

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
  vi.useFakeTimers({ now: new Date(2026, 11, 10, 12), toFake: ['Date'] }); // 10 dic 2026
  llamadas = [];
  historia = [];
  mesQueSalda = { month: 11, year: 2026 };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    llamadas.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });
    if (url.endsWith('/mark-paid') && method === 'POST') {
      return { ok: true, json: async () => ({ targetMonth: mesQueSalda.month, targetYear: mesQueSalda.year }) };
    }
    if (url.endsWith('/records') && method === 'POST') {
      const { month, year, amount } = JSON.parse(String(init?.body)) as { month: number; year: number; amount: number };
      return {
        ok: true,
        json: async () => ({
          id: `r-${year}-${month}`, month, year, amount, actualAmount: null,
          paidAt: new Date().toISOString(), paymentMethod: null, bankAccount: null, notes: null,
        }),
      };
    }
    if (url.endsWith('/records')) return { ok: true, json: async () => historia };
    return { ok: true, json: async () => ({}) };
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const PAGADO = { status: 'paid', amount: 18, actualAmount: null } as MonthlyPayment['currentRecord'];

/** La luz: mensual y automática, día 5. Diciembre cobrado, noviembre sin registrar. */
function luz(over: Partial<MonthlyPayment> = {}): MonthlyPayment {
  return {
    id: 'p1',
    name: 'Luz',
    amount: 18,
    dueDay: 5,
    category: 'utilities',
    currency: 'USD',
    isActive: true,
    frequency: 'monthly',
    isAutoPay: true,
    paymentMethod: 'cash',
    businessShare: 0,
    isPaidThisMonth: true,
    cicloPagado: true,
    currentRecord: PAGADO,
    unpaidMonths: [{ month: 11, year: 2026 }],
    missedMonths: 1,
    accumulatedDebt: 18,
    daysUntilDue: 26,
    nextDueDate: new Date(2027, 0, 5, 12).toISOString(),
    totalPaidAllTime: 54,
    paidCountAllTime: 3,
    ...over,
  } as MonthlyPayment;
}

/** Un seguro de cada 6 meses, en abril y octubre, día 12. */
function seguro(over: Partial<MonthlyPayment> = {}): MonthlyPayment {
  return luz({
    name: 'Seguro',
    amount: 40,
    dueDay: 12,
    category: 'insurance',
    frequency: 'semiannual',
    anchorMonth: 4,
    isAutoPay: false,
    cicloPagado: false,
    currentRecord: undefined,
    unpaidMonths: [],
    missedMonths: 0,
    accumulatedDebt: 0,
    daysUntilDue: 132,
    nextDueDate: new Date(2027, 3, 12, 12).toISOString(),
    ...over,
  });
}

function montar(p: MonthlyPayment) {
  const onUpdated = vi.fn();
  render(<PaymentCard payment={p} onDeleted={() => {}} onUpdated={onUpdated} onSnoozed={() => {}} />);
  return onUpdated;
}

function abrirHoja(p: MonthlyPayment) {
  const onUpdated = montar(p);
  fireEvent.click(screen.getByRole('button', { name: new RegExp(p.name) }));
  return onUpdated;
}

const ultimo = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)?.[0] as MonthlyPayment;

describe('PaymentCard — los atrasos se ven aunque el mes esté pagado', () => {
  it('este mes cobrado y el anterior sin registrar: la tarjeta enseña el atraso', () => {
    montar(luz());
    expect(screen.getByText('✓ Pagado este mes')).toBeInTheDocument();
    expect(screen.getByText('🚨 Ya llevas acumulado')).toBeInTheDocument();
    expect(screen.getByText('1 mes sin pagar: nov')).toBeInTheDocument();
    // No es un pago pendiente de este mes: sin los botones rápidos.
    expect(screen.queryByRole('button', { name: '✅ Pagado' })).not.toBeInTheDocument();
  });

  it('sin atrasos, nada que enseñar', () => {
    montar(luz({ unpaidMonths: [], missedMonths: 0, accumulatedDebt: 0 }));
    expect(screen.queryByText('🚨 Ya llevas acumulado')).not.toBeInTheDocument();
  });

  it('fuera de su mes, el atraso se ve y entra en lo que hay que juntar al día', () => {
    vi.setSystemTime(new Date(2026, 11, 1, 12));
    montar(seguro({ unpaidMonths: [{ month: 10, year: 2026 }], missedMonths: 1, accumulatedDebt: 40 }));
    expect(screen.getByText('🚨 Ya llevas acumulado')).toBeInTheDocument();
    expect(screen.getByText('1 mes sin pagar: oct')).toBeInTheDocument();
    // $40 de octubre + $40 de abril en 132 días: 8000 ¢ / 132 = 60.6 → 61 ¢.
    const cifra = screen.getByText('🎯 USD 0.61 al día');
    expect(cifra).toHaveAttribute('title', 'USD 80.00 en 132 días');
  });
});

describe('PaymentDetailSheet — pagar el atraso con el mes ya pagado', () => {
  it('la hoja enseña lo acumulado y el botón paga ese mes, no desmarca este', async () => {
    abrirHoja(luz());
    expect(await screen.findByText('🚨 Acumulado')).toBeInTheDocument();
    expect(screen.getByText('Pagado este mes')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '↩ Desmarcar como pagado' })).not.toBeInTheDocument();

    // Es lo que toca hacer, y se ve así: azul, no con el gris de «Desmarcar».
    const pagar = screen.getByRole('button', { name: '✓ Pagar noviembre 2026' });
    expect(pagar).toHaveClass('bg-sky-500');
    fireEvent.click(pagar);
    await waitFor(() => expect(screen.getByText('Registrar pago').closest('dialog')).toHaveAttribute('open'));
    expect(screen.getByText(/Se abonará al mes más antiguo pendiente/).textContent).toContain('Noviembre 2026');
    expect(llamadas.some((l) => l.method === 'DELETE')).toBe(false);
  });

  it('con dos atrasos, el botón paga el más antiguo', async () => {
    abrirHoja(luz({ unpaidMonths: [{ month: 10, year: 2026 }, { month: 11, year: 2026 }], missedMonths: 2, accumulatedDebt: 36 }));
    expect(await screen.findByRole('button', { name: '✓ Pagar octubre 2026' })).toBeInTheDocument();
  });

  it('al pagarlo, el atraso se va y este mes sigue pagado', async () => {
    const onUpdated = abrirHoja(luz());
    fireEvent.click(await screen.findByRole('button', { name: '✓ Pagar noviembre 2026' }));
    await waitFor(() => expect(screen.getByText('Registrar pago').closest('dialog')).toHaveAttribute('open'));
    fireEvent.click(screen.getByRole('button', { name: '✓ Confirmar pago' }));

    await waitFor(() => expect(onUpdated).toHaveBeenCalled());
    expect(ultimo(onUpdated)).toMatchObject({ isPaidThisMonth: true, unpaidMonths: [], missedMonths: 0, accumulatedDebt: 0 });
    expect(screen.queryByText('🚨 Ya llevas acumulado')).not.toBeInTheDocument();
    // Sin atrasos y con el mes pagado, el botón vuelve a ser el gris de deshacer.
    expect(await screen.findByRole('button', { name: '↩ Desmarcar como pagado' })).not.toHaveClass('bg-sky-500');
  });
});

describe('PaymentDetailSheet — el historial mueve lo que dice la hoja', () => {
  it('borrar el pago adelantado: vuelve a «No toca este mes»', async () => {
    vi.setSystemTime(new Date(2026, 11, 1, 12));
    historia = [
      { id: 'r-abr', month: 4, year: 2027, amount: 40, actualAmount: null, paidAt: '2026-11-25T12:00:00.000Z', paymentMethod: 'cash', bankAccount: null, notes: null },
      { id: 'r-oct', month: 10, year: 2026, amount: 40, actualAmount: null, paidAt: '2026-10-12T12:00:00.000Z', paymentMethod: 'cash', bankAccount: null, notes: null },
    ];
    const onUpdated = abrirHoja(seguro({ cicloPagado: true }));
    expect(await screen.findByText('Abril 2027 pagado por adelantado')).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: /Abr 2027/ }));
    fireEvent.click(screen.getByRole('button', { name: '🗑 Eliminar' }));
    fireEvent.click(screen.getByRole('button', { name: '¿Seguro? Sí, eliminar' }));

    expect(await screen.findByText('No toca este mes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '✓ Pagar por adelantado' })).toBeInTheDocument();
    expect(ultimo(onUpdated)).toMatchObject({ cicloPagado: false, isPaidThisMonth: true, unpaidMonths: [] });
    expect(llamadas.some((l) => l.method === 'DELETE' && l.url.endsWith('/records/r-abr'))).toBe(true);
  });

  it('apuntar un pago en este mes, fuera de su mes: la hoja lo da por pagado este mes', async () => {
    vi.setSystemTime(new Date(2026, 11, 1, 12));
    const onUpdated = abrirHoja(seguro());
    expect(await screen.findByText('No toca este mes')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '＋ Registrar pago de otro mes' }));
    fireEvent.click(screen.getByRole('button', { name: '✓ Registrar' }));

    expect(await screen.findByText('Pagado este mes')).toBeInTheDocument();
    expect(ultimo(onUpdated).currentRecord).toMatchObject({ status: 'paid', month: 12, year: 2026, amount: 40 });
    expect(ultimo(onUpdated).cicloPagado).toBe(false); // diciembre no es su próximo cobro
  });

  it('con abril ya adelantado, apuntar este mes no cambia el próximo cobro', async () => {
    vi.setSystemTime(new Date(2026, 11, 1, 12));
    const onUpdated = abrirHoja(seguro({ cicloPagado: true, daysUntilDue: 315, nextDueDate: new Date(2027, 9, 12, 12).toISOString() }));
    fireEvent.click(await screen.findByRole('button', { name: '＋ Registrar pago de otro mes' }));
    fireEvent.click(screen.getByRole('button', { name: '✓ Registrar' }));

    expect(await screen.findByText('Pagado este mes')).toBeInTheDocument();
    expect(ultimo(onUpdated)).toMatchObject({ cicloPagado: true, daysUntilDue: 315 }); // el 12 de octubre
  });

  it('borrar un pago de este mes que no tocaba: vuelve el adelantado, y el próximo sigue en octubre', async () => {
    vi.setSystemTime(new Date(2026, 11, 1, 12));
    const pago = (id: string, month: number, year: number) => ({
      id, month, year, amount: 40, actualAmount: null, paidAt: '2026-11-25T12:00:00.000Z',
      paymentMethod: 'cash', bankAccount: null, notes: null,
    });
    historia = [pago('r-dic', 12, 2026), pago('r-abr', 4, 2027), pago('r-oct', 10, 2026)];
    const onUpdated = abrirHoja(seguro({
      cicloPagado: true,
      currentRecord: { status: 'paid', amount: 40, actualAmount: null } as MonthlyPayment['currentRecord'],
      daysUntilDue: 315,
      nextDueDate: new Date(2027, 9, 12, 12).toISOString(),
    }));
    expect(await screen.findByText('Pagado este mes')).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: /Dic 2026/ }));
    fireEvent.click(screen.getByRole('button', { name: '🗑 Eliminar' }));
    fireEvent.click(screen.getByRole('button', { name: '¿Seguro? Sí, eliminar' }));

    expect(await screen.findByText('Abril 2027 pagado por adelantado')).toBeInTheDocument();
    expect(ultimo(onUpdated).currentRecord).toBeUndefined();
    expect(ultimo(onUpdated)).toMatchObject({ cicloPagado: true, daysUntilDue: 315 });
  });

  it('apuntar su mes en su mes: queda pagado y el ciclo también', async () => {
    vi.setSystemTime(new Date(2027, 3, 20, 12)); // 20 abr 2027, el 12 ya pasó
    mesQueSalda = { month: 4, year: 2027 };
    const onUpdated = abrirHoja(seguro({
      isPaidThisMonth: false,
      unpaidMonths: [{ month: 4, year: 2027 }],
      missedMonths: 1,
      accumulatedDebt: 40,
      daysUntilDue: -8,
      nextDueDate: new Date(2027, 3, 12, 12).toISOString(),
    }));

    fireEvent.click(await screen.findByRole('button', { name: '＋ Registrar pago de otro mes' }));
    fireEvent.click(screen.getByRole('button', { name: '✓ Registrar' }));

    expect(await screen.findByText('Pagado este mes')).toBeInTheDocument();
    expect(ultimo(onUpdated)).toMatchObject({ isPaidThisMonth: true, cicloPagado: true, unpaidMonths: [] });
  });
});
