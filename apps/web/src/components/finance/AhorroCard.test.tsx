import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomeSource } from '@/lib/finance-engine';
import { resumirAhorro, type DatosDeAhorro, type ResumenDeAhorro } from '@/lib/ahorro';
import AhorroCard from './AhorroCard';
import { fraseDelCuadre, fechaCorta, desdeElMes } from './ahorro-ui';

// Cifras y nombres inventados: el repositorio es público.

const SUELDO: IncomeSource = {
  id: 'sueldo', name: 'Trabajo', amount: 4000, frequency: 'monthly', isActive: true, note: null,
  businessShare: 0, receivedOn: '2026-08-03', asOf: null,
};

/** Con el motor de verdad: la tarjeta no puede decir otra cosa que el cálculo. */
function resumen(over: Partial<DatosDeAhorro> = {}, incomes: IncomeSource[] = [SUELDO]): ResumenDeAhorro {
  return resumirAhorro(
    {
      hoy: '2026-10-20',
      congelados: [],
      saldos: [],
      salidas: [
        { dia: '2026-08-10', tipo: 'recibo', conTarjeta: false, total: 1500, negocio: 0 },
        { dia: '2026-09-10', tipo: 'recibo', conTarjeta: false, total: 3000, negocio: 0 },
        { dia: '2026-10-04', tipo: 'fuera', conTarjeta: false, total: 100, negocio: 0 },
      ],
      ...over,
    },
    incomes,
    { soloPersonal: false },
  );
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => new Response('{}'));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const pintar = (ahorro: ResumenDeAhorro, onCambio = vi.fn(), onAbrirIngresos = vi.fn()) =>
  render(<AhorroCard ahorro={ahorro} soloPersonal={false} onCambio={onCambio} onAbrirIngresos={onAbrirIngresos} />);

const llamadas = (metodo: string) =>
  fetchMock.mock.calls.filter(([, init]) => ((init as RequestInit | undefined)?.method ?? 'GET') === metodo);

describe('ahorro-ui', () => {
  it('fechas cortas y «desde» con el año solo cuando no es este', () => {
    expect(fechaCorta('2026-12-05', '2026-12-17')).toBe('5 dic');
    expect(fechaCorta('2025-12-05', '2026-12-17')).toBe('5 dic 25');
    expect(desdeElMes('2026-08', '2026-12-17')).toBe('desde agosto');
    expect(desdeElMes('2025-11', '2026-12-17')).toBe('desde noviembre de 2025');
  });

  it('el cuadre dice si se escapó dinero, si sobra o si cuadra', () => {
    const base = { desde: '2026-11-01', hasta: '2026-12-01', esperado: 1000, real: 0 };
    expect(fraseDelCuadre({ ...base, diferencia: -200 }, '2026-12-17').texto).toBe('Se escaparon $200 del 1 nov al 1 dic');
    expect(fraseDelCuadre({ ...base, diferencia: 75 }, '2026-12-17').texto).toBe('Tienes $75 más de lo que la app vio del 1 nov al 1 dic');
    expect(fraseDelCuadre({ ...base, diferencia: 0.3 }, '2026-12-17').emoji).toBe('✅');
  });
});

describe('AhorroCard', () => {
  it('sin saldo apuntado: lo que te ha quedado desde el primer mes con ingresos', () => {
    pintar(resumen());
    // 2500 + 1000 + 3900
    expect(screen.getByText('Deberías tener ahorrado')).toBeInTheDocument();
    expect(screen.getByText('$7,400')).toBeInTheDocument();
    expect(screen.getByText('Lo que te ha quedado desde agosto')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /¿cuánto tienes ahorrado hoy\?/i })).toBeInTheDocument();
  });

  it('con saldo: el saldo más lo que pasó después, y el último cuadre', () => {
    pintar(resumen({
      saldos: [
        { id: 's1', dia: '2026-10-01', monto: 2000 },
        { id: 's2', dia: '2026-10-10', monto: 5700 },
      ],
    }));
    // 2000 + 0 (el sueldo de octubre ya estaba el día 1) − 100 = 1900 esperado; tiene 5700.
    expect(screen.getByText('Deberías tener')).toBeInTheDocument();
    expect(screen.getByText('$5,700')).toBeInTheDocument();
    expect(screen.getByText('Apuntaste $5,700 el 10 oct')).toBeInTheDocument();
    expect(screen.getByText('Tienes $3,800 más de lo que la app vio del 1 oct al 10 oct')).toBeInTheDocument();
  });

  it('el mes en curso va en su fila; las barras, solo los meses cerrados', () => {
    pintar(resumen());
    expect(screen.getByText('Este mes, por ahora')).toBeInTheDocument();
    expect(screen.getByText('te quedan $3,900')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'agosto: quedaron $2,500' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'septiembre: quedaron $1,000' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^octubre:/ })).toBeNull();
    expect(screen.getByText('De media te quedan $1,750 al mes · el 44 % de lo que entra')).toBeInTheDocument();
  });

  it('sin ingresos, un solo botón: apuntar lo que ganas', () => {
    const onAbrirIngresos = vi.fn();
    pintar(resumen({}, []), vi.fn(), onAbrirIngresos);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /apuntar lo que ganas/i }));
    expect(onAbrirIngresos).toHaveBeenCalled();
  });

  it('lo que pasó desde el saldo va con su signo', () => {
    pintar(resumen({ saldos: [{ id: 's1', dia: '2026-10-01', monto: 2000 }] }));
    // 2000 − 100 de la cena del 4 oct.
    expect(screen.getByText('$1,900')).toBeInTheDocument();
    expect(screen.getByText('Apuntaste $2,000 el 1 oct · desde entonces −$100')).toBeInTheDocument();
  });

  it('apuntar lo que tienes manda la cifra y el día, y relee el Plan', async () => {
    const onCambio = vi.fn();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'n', dia: '2026-10-20', monto: 1234.5 }), { status: 201 }));
    pintar(resumen(), onCambio);
    fireEvent.click(screen.getByRole('button', { name: /¿cuánto tienes ahorrado hoy\?/i }));
    const guardar = screen.getByRole('button', { name: 'Guardar' });
    expect(guardar).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Cuánto tienes'), { target: { value: '1,234.50' } });
    fireEvent.click(guardar);
    await waitFor(() => expect(onCambio).toHaveBeenCalled());
    const [url, init] = llamadas('POST')[0];
    expect(url).toBe('/api/finance/ahorro/saldos');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ monto: 1234.5, dia: '2026-10-20' });
  });

  it('un error del servidor se queda a la vista y no relee nada', async () => {
    const onCambio = vi.fn();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Esa fecha todavía no ha llegado' }), { status: 422 }));
    pintar(resumen(), onCambio);
    fireEvent.click(screen.getByRole('button', { name: /¿cuánto tienes ahorrado hoy\?/i }));
    fireEvent.change(screen.getByLabelText('Cuánto tienes'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Esa fecha todavía no ha llegado');
    expect(onCambio).not.toHaveBeenCalled();
  });

  it('quitar un saldo pide un segundo toque', async () => {
    const onCambio = vi.fn();
    pintar(resumen({ saldos: [{ id: '0f1e2d3c-4b5a-4968-8776-655443322110', dia: '2026-10-01', monto: 2000 }] }), onCambio);
    fireEvent.click(screen.getByRole('button', { name: /apuntar lo que tienes hoy/i }));
    const saldos = screen.getByRole('region', { name: 'Tus saldos' });
    fireEvent.click(within(saldos).getByRole('button', { name: 'Quitar' }));
    expect(llamadas('DELETE')).toHaveLength(0);
    fireEvent.click(within(saldos).getByRole('button', { name: '¿Quitar?' }));
    await waitFor(() => expect(onCambio).toHaveBeenCalled());
    expect(llamadas('DELETE')[0][0]).toBe('/api/finance/ahorro/saldos/0f1e2d3c-4b5a-4968-8776-655443322110');
  });
});

describe('la hoja de un mes', () => {
  const TICKETS = [
    { id: 't1', dia: '2026-09-21', tienda: 'Mercado Sol', tipo: 'grocery', total: 62.4, conTarjeta: false },
    { id: 't2', dia: '2026-09-12', tienda: 'Gasolinera Norte', tipo: 'fuel', total: 38, conTarjeta: true },
  ];

  it('enseña lo que entró y salió, y marca un ticket con 💳', async () => {
    const onCambio = vi.fn();
    fetchMock.mockImplementation(async (url: string) =>
      url.startsWith('/api/finance/ahorro/mes') ? new Response(JSON.stringify({ tickets: TICKETS })) : new Response('{}'));
    pintar(resumen(), onCambio);
    fireEvent.click(screen.getByRole('button', { name: 'septiembre: quedaron $1,000' }));
    expect(screen.getByText('Septiembre 2026')).toBeInTheDocument();
    expect(screen.getByText('Te quedaron $1,000')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/finance/ahorro/mes?mes=2026-09', expect.anything());

    const mercado = await screen.findByRole('button', { name: 'Con tarjeta: Mercado Sol $62.40' });
    expect(mercado).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Con tarjeta: Gasolinera Norte $38' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(mercado);
    expect(mercado).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(onCambio).toHaveBeenCalled());
    const [url, init] = llamadas('PATCH')[0];
    expect(url).toBe('/api/shopping-trips/t1');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ paidWithCredit: true });
  });

  it('si no se guarda, el ticket vuelve como estaba', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.startsWith('/api/finance/ahorro/mes')
        ? new Response(JSON.stringify({ tickets: TICKETS }))
        : new Response('{}', { status: 500 }));
    pintar(resumen());
    fireEvent.click(screen.getByRole('button', { name: 'septiembre: quedaron $1,000' }));
    const gasolinera = await screen.findByRole('button', { name: 'Con tarjeta: Gasolinera Norte $38' });
    fireEvent.click(gasolinera);
    expect(gasolinera).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(gasolinera).toHaveAttribute('aria-pressed', 'true'));
  });
});
