import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MonthlyPayment } from '@foody/types';
import PaymentCard from './PaymentCard';
import { ToastProvider } from '@/components/ui/Toast';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

/**
 * Pausar y reanudar desde la hoja del recibo, y cómo se ve la tarjeta en
 * pausa: sin nada que reclamar, sin cuenta atrás y sin «al día», porque no
 * cuenta en el mes. Lo atrasado de antes de pausar sí se ve y se puede pagar.
 *
 * Nombres e importes inventados: el repo es público.
 */
const HOY = new Date(2026, 11, 12, 12); // 12 de diciembre de 2026
const PAUSADO_DESDE = new Date(2026, 10, 20, 12).toISOString();

/** Lo que devuelve el servidor a cada PATCH, y lo que se le mandó. */
let respuesta: Partial<MonthlyPayment> = {};
let enviados: { url: string; init?: RequestInit }[] = [];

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
  enviados = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    enviados.push({ url, init });
    return { ok: true, json: async () => (init?.method === 'PATCH' ? respuesta : []) };
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function pago(over: Partial<MonthlyPayment> = {}): MonthlyPayment {
  return {
    id: 'p1',
    name: 'Gimnasio',
    amount: 60,
    dueDay: 15,
    frequency: 'monthly',
    category: 'other',
    currency: 'USD',
    isActive: true,
    isPaidThisMonth: false,
    businessShare: 0,
    daysUntilDue: 3,
    snoozedUntil: null,
    unpaidMonths: [],
    ...over,
  } as MonthlyPayment;
}

const parches = () => enviados.filter((e) => e.init?.method === 'PATCH').map((e) => JSON.parse(String(e.init?.body)));

function pintar(p: MonthlyPayment) {
  const onUpdated = vi.fn();
  render(
    <ToastProvider>
      <PaymentCard payment={p} onDeleted={() => {}} onUpdated={onUpdated} onSnoozed={() => {}} />
    </ToastProvider>,
  );
  return onUpdated;
}

const abrirHoja = () => fireEvent.click(screen.getByRole('button', { name: /Gimnasio/ }));

describe('PaymentCard — la tarjeta en pausa', () => {
  it('dice desde cuándo está en pausa, sin «al día», sin cuenta atrás y sin «Pagado»', () => {
    pintar(pago({ pausedAt: PAUSADO_DESDE }));
    const tarjeta = screen.getByRole('button', { name: /Gimnasio/ });
    expect(tarjeta).toHaveTextContent('⏸ En pausa desde 20 nov');
    expect(tarjeta).not.toHaveTextContent('al día');
    expect(tarjeta).not.toHaveTextContent(/En 3 días/);
    expect(screen.queryByRole('button', { name: 'Pagado' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Posponer/ })).toBeNull();
  });

  it('lo atrasado de antes de pausar se sigue viendo', () => {
    pintar(pago({ pausedAt: PAUSADO_DESDE, unpaidMonths: [{ month: 10, year: 2026 }], missedMonths: 1, accumulatedDebt: 60 }));
    expect(screen.getByRole('button', { name: /Gimnasio/ })).toHaveTextContent('Ya llevas acumulado');
  });
});

describe('PaymentCard — pausar desde la hoja', () => {
  it('«Pausar» lo manda, la tarjeta pasa a pausa, la hoja se cierra y el aviso lo dice', async () => {
    respuesta = pago({ pausedAt: HOY.toISOString(), isPaidThisMonth: true });
    const onUpdated = pintar(pago());
    abrirHoja();
    fireEvent.click(await screen.findByRole('button', { name: 'Pausar' }));

    await waitFor(() => expect(onUpdated).toHaveBeenCalled());
    expect(parches()).toEqual([{ paused: true }]);
    expect(enviados.find((e) => e.init?.method === 'PATCH')?.url).toBe('/api/payments/p1');
    expect((onUpdated.mock.calls[0][0] as MonthlyPayment).pausedAt).toBe(HOY.toISOString());
    expect(screen.getByRole('button', { name: /Gimnasio/ })).toHaveTextContent('⏸ En pausa');
    expect(screen.queryByRole('button', { name: 'Pausar' })).toBeNull();
    expect(screen.getByText('Gimnasio en pausa: ya no cuenta en los gastos del mes')).toBeInTheDocument();
  });

  it('«Deshacer» del aviso lo reanuda', async () => {
    respuesta = pago({ pausedAt: HOY.toISOString(), isPaidThisMonth: true });
    pintar(pago());
    abrirHoja();
    fireEvent.click(await screen.findByRole('button', { name: 'Pausar' }));
    const deshacer = await screen.findByRole('button', { name: 'Deshacer' });

    respuesta = pago();
    fireEvent.click(deshacer);
    await waitFor(() => expect(parches()).toEqual([{ paused: true }, { paused: false }]));
    expect(await screen.findByText('Gimnasio vuelve a contar en los gastos del mes')).toBeInTheDocument();
  });

  it('si no se pudo, lo dice y la tarjeta no cambia', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (
      init?.method === 'PATCH'
        ? { ok: false, json: async () => ({ message: 'Error del servidor' }) }
        : { ok: true, json: async () => [] }
    )));
    const onUpdated = pintar(pago());
    abrirHoja();
    fireEvent.click(await screen.findByRole('button', { name: 'Pausar' }));
    expect(await screen.findByText('Error del servidor')).toBeInTheDocument();
    expect(onUpdated).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Gimnasio/ })).not.toHaveTextContent('⏸ En pausa');
  });
});

describe('PaymentCard — la hoja de un recibo en pausa', () => {
  it('ofrece «Reanudar», y sin atrasos no ofrece pagar', async () => {
    pintar(pago({ pausedAt: PAUSADO_DESDE, isPaidThisMonth: true }));
    abrirHoja();
    expect(await screen.findByRole('button', { name: 'Reanudar' })).toBeInTheDocument();
    expect(screen.getByText('No cuenta en los gastos del mes')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Marcar como pagado|Pagar/ })).toBeNull();
  });

  it('con un atraso de antes de pausar, deja pagarlo', async () => {
    pintar(pago({ pausedAt: PAUSADO_DESDE, unpaidMonths: [{ month: 10, year: 2026 }], missedMonths: 1, accumulatedDebt: 60 }));
    abrirHoja();
    expect(await screen.findByRole('button', { name: '✓ Pagar octubre 2026' })).toBeInTheDocument();
  });

  it('«Reanudar» lo manda y la tarjeta vuelve a contar', async () => {
    respuesta = pago({ pausas: [{ desde: PAUSADO_DESDE, hasta: HOY.toISOString() }] });
    const onUpdated = pintar(pago({ pausedAt: PAUSADO_DESDE, isPaidThisMonth: true }));
    abrirHoja();
    fireEvent.click(await screen.findByRole('button', { name: 'Reanudar' }));
    await waitFor(() => expect(onUpdated).toHaveBeenCalled());
    expect(parches()).toEqual([{ paused: false }]);
    expect(screen.getByRole('button', { name: /Gimnasio/ })).not.toHaveTextContent('⏸ En pausa');
    expect(screen.getByRole('button', { name: 'Pagado' })).toBeInTheDocument();
  });
});
