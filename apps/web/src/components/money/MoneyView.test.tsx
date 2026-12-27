import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: vi.fn() }) }));

import { OBJETIVOS } from '@/lib/dinero';
import MoneyView from './MoneyView';
import { MUESTRA } from './muestra';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); refresh.mockReset(); });
const bloque = (nombre: string) => within(screen.getByRole('region', { name: nombre }));

describe('Mi dinero', () => {
  it('arriba, lo que tienes y lo que debes', () => {
    render(<MoneyView data={MUESTRA} />);
    const r = bloque('Resumen');
    expect(r.getByText('$2,100')).toBeInTheDocument();
    expect(r.getByText('$4,900')).toBeInTheDocument();
  });

  it('sin elegir se ve todo; eligiendo, solo eso', () => {
    const { rerender } = render(<MoneyView data={MUESTRA} />);
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(OBJETIVOS.length);
    rerender(<MoneyView data={{ ...MUESTRA, objetivos: ['cuentas', 'deudas'] }} />);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Tus cuentas', 'Salir de deudas']);
  });

  it('elegir guarda los objetivos y pide la foto nueva', async () => {
    const f = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', f);
    render(<MoneyView data={MUESTRA} />);
    fireEvent.click(screen.getByRole('button', { name: /Elegir en qué quiero trabajar/ }));
    const hoja = screen;
    expect(hoja.getByRole('button', { name: 'Continuar' })).toBeDisabled();
    fireEvent.click(hoja.getByRole('button', { name: 'Salir de deudas' }));
    fireEvent.click(hoja.getByRole('button', { name: 'Continuar' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/finance/ajustes');
    expect(JSON.parse(String(init.body))).toEqual({ objetivos: ['deudas'] });
  });

  it('una cuenta admite un saldo en rojo', async () => {
    const f = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', f);
    render(<MoneyView data={MUESTRA} />);
    fireEvent.click(screen.getByRole('button', { name: /Cheques/ }));
    fireEvent.change(screen.getByLabelText('Cuánto hay'), { target: { value: '-20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(f).toHaveBeenCalled());
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ id: 'c1', saldo: -20 });
  });

  it('el gasto se puede mirar en otro mes', () => {
    render(<MoneyView data={MUESTRA} />);
    const b = bloque('En qué se va');
    expect(b.getByText('$1,174')).toBeInTheDocument();
    fireEvent.click(b.getByRole('button', { name: /mayo/i }));
    expect(b.getByText('$1,090')).toBeInTheDocument();
  });

  it('un gasto grande cuenta lo que ya vence', () => {
    render(<MoneyView data={MUESTRA} />);
    const b = bloque('¿Me lo puedo permitir?');
    fireEvent.change(b.getByLabelText('Cuánto cuesta'), { target: { value: '2050' } });
    expect(b.getByText(/no alcanza/)).toBeInTheDocument();
    expect(b.getByText(/Te faltarían \$103/)).toBeInTheDocument();
  });

  // Se quitaron una vez de Deudas las tarjetas de verdad desde otra pantalla.
  it('desde aquí no se borra ninguna deuda', () => {
    render(<MoneyView data={MUESTRA} />);
    expect(screen.queryByRole('button', { name: /borrar|eliminar/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Banco Azul/ })).toBeNull();
  });

  it('sin nada apuntado, invita a empezar', () => {
    render(<MoneyView data={{ ...MUESTRA, cuentas: [], tarjetas: [], ordenDePago: [], gastos: [], recurrentes: [], vencimientos: [], avisos: [], metas: [], meses: [], topes: {}, topeDelSuper: 0, ingresosDelAnio: {}, debes: 0, esencialAlMes: 0 }} />);
    expect(screen.getByRole('button', { name: 'Apuntar mi primera cuenta' })).toBeInTheDocument();
  });
});
