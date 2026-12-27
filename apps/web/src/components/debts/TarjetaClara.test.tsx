import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CardStatementInfo, DebtWithProjection } from '@/lib/debt-data';
import ComoFuncionaLaTarjeta from './ComoFuncionaLaTarjeta';
import CompraConTarjetaModal from './CompraConTarjetaModal';
import MinimoDeLaTarjeta from './MinimoDeLaTarjeta';

const tramo = (t: Partial<DebtWithProjection>, interes = 0) => ({
  id: 'compras', name: 'Compras', kind: 'credit_card', issuer: 'Banco', accountLast4: '2741', currency: 'USD',
  currentBalance: 300, statementDay: 20, dueDay: 17, rate: 24, ratePeriod: 'annual_nominal', compounding: 'monthly',
  dayCount: 'ACT/365', promoEndsOn: null, rateAfterPromo: null, promoKind: 'cero',
  breakdown: { principalOwed: t.currentBalance ?? 300, interestOwed: 0, feesOwed: 0 },
  projection: { monthlyInterest: interes, installment: 40 }, ...t,
}) as unknown as DebtWithProjection;
const TRAMOS = [
  tramo({ id: 'promo', name: 'Promo', currentBalance: 8000, rate: 0, promoEndsOn: '2026-07-20', rateAfterPromo: 24 }),
  tramo({}, 6),
];
const ESTADO: CardStatementInfo = { cardGroup: 'g', closingDate: '2026-05-20', minimumDue: 140, dueDate: '2026-06-17', newBalance: 8300, paidSinceClosing: 0, interestCharged: 0.35 };

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-02T15:00:00Z') }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('el mínimo no se lee como interés', () => {
  it('van las dos cifras, cada una con su nombre', () => {
    render(<MinimoDeLaTarjeta tramos={TRAMOS} estado={ESTADO} condiciones={null} />);
    expect(screen.getByText(/Mínimo del estado/).nextElementSibling).toHaveTextContent('$140.00');
    expect(screen.getByText('Interés que cobró ese estado').nextElementSibling).toHaveTextContent('$0.35');
  });
  it('un estado de hace dos cierres ya no da su mínimo por bueno', () => {
    render(<MinimoDeLaTarjeta tramos={TRAMOS} estado={{ ...ESTADO, closingDate: '2026-03-20' }} condiciones={null} />);
    expect(screen.queryByText('$140.00')).toBeNull();
    expect(screen.getByText('Pago mínimo estimado')).toBeInTheDocument();
    expect(screen.getByText(/ya cerró el/)).toBeInTheDocument();
  });
});

it('las reglas dicen qué cobra y cuándo acaba el 0 %', () => {
  render(<ComoFuncionaLaTarjeta tramos={TRAMOS} estado={ESTADO} condiciones={null} />);
  expect(screen.getByText('El mínimo no es interés')).toBeInTheDocument();
  expect(screen.getByText('Sale solo de Compras ($300.00).')).toBeInTheDocument();
  expect(screen.getByText(/pasa al 24 %/)).toHaveTextContent('$160.00 al mes');
});

it('una compra va sola al saldo que cobra', async () => {
  const f = vi.fn(async () => new Response(JSON.stringify(TRAMOS[1]), { status: 200 }));
  vi.stubGlobal('fetch', f);
  const onSaved = vi.fn();
  render(<CompraConTarjetaModal tramos={TRAMOS} onClose={vi.fn()} onSaved={onSaved} />);
  fireEvent.change(screen.getByLabelText('Cuánto gastaste'), { target: { value: '25.50' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apuntar la compra' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('/api/debts/compras/movements');
  expect(JSON.parse(String(init.body))).toMatchObject({ kind: 'charge', amount: 25.5 });
});
