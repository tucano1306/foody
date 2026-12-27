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

  it('la página enseña los bloques en el orden guardado', () => {
    const { rerender } = render(<MoneyView data={MUESTRA} />);
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(OBJETIVOS.length);
    rerender(<MoneyView data={{ ...MUESTRA, pagina: ['deudas', { id: 'g:x', titulo: 'Comida', mira: 'gasto', por: 'lugar', meses: 1, categoria: 'dining' }, 'cuentas'] }} />);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Salir de deudas', 'Comida', 'Tus cuentas']);
    expect(bloque('Comida').getByText('Pizzería')).toBeInTheDocument();
  });

  it('la primera vez: bienvenida, en qué trabajar, cuentas y a la página', async () => {
    const f = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', f);
    const { rerender } = render(<MoneyView data={{ ...MUESTRA, pagina: null }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Empezar' }));
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Salir de deudas' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/finance/ajustes');
    expect(JSON.parse(String(init.body))).toEqual({ pagina: ['deudas'] });
    // La foto nueva ya trae la página: el paso de las cuentas no se salta.
    rerender(<MoneyView data={{ ...MUESTRA, pagina: ['deudas'] }} />);
    expect(await screen.findByText('¿Qué cuentas tienes?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Listo' }));
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Salir de deudas']);
  });

  it('los bloques se mueven, se quitan y se añaden', async () => {
    const f = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', f);
    render(<MoneyView data={{ ...MUESTRA, pagina: ['cuentas', 'gasto', 'deudas'] }} />);
    fireEvent.click(screen.getByRole('button', { name: /Cambiar mi página/ }));
    fireEvent.click(screen.getByRole('button', { name: /Subir .*Salir de deudas/ }));
    fireEvent.click(screen.getByRole('button', { name: /Quitar .*Tus cuentas/ }));
    fireEvent.click(screen.getByRole('button', { name: /＋ Tu crédito/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Listo' }));
    await waitFor(() => expect(f).toHaveBeenCalled());
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ pagina: ['deudas', 'gasto', 'credito'] });
  });

  it('detrás de una cifra están sus movimientos, y se pueden buscar', () => {
    render(<MoneyView data={MUESTRA} />);
    fireEvent.click(bloque('En qué se va').getByRole('button', { name: /Comida fuera/ }));
    expect(screen.getByText('2 movimientos · $131 de gasto')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Buscar movimientos'), { target: { value: 'pizzeria' } });
    expect(screen.getByRole('link', { name: /Pizzería/ })).toHaveAttribute('href', '/shopping-trips/v2');
    expect(screen.queryByRole('link', { name: /Cafetería/ })).toBeNull();
  });

  it('se le pregunta a Claude, dibuja con los datos de verdad y se fija', async () => {
    const receta = '{"titulo":"Fuera, por sitio","mira":"gasto","por":"lugar","meses":1,"categoria":"dining"}';
    const f = vi.fn(async (url: string) => new Response(url.endsWith('/chat') ? `Van **$131**.\n\`\`\`grafica\n${receta}\n\`\`\`` : '{}'));
    vi.stubGlobal('fetch', f);
    render(<MoneyView data={{ ...MUESTRA, pagina: ['cuentas'] }} />);
    fireEvent.click(screen.getByRole('button', { name: '¿En qué se me fue el dinero este mes?' }));
    expect(await screen.findByText('Fuera, por sitio')).toBeInTheDocument();
    expect(screen.getByText('$81')).toBeInTheDocument();
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ mensajes: [{ de: 'yo', texto: '¿En qué se me fue el dinero este mes?' }] });
    fireEvent.click(screen.getByRole('button', { name: /Fijar en mi página/ }));
    await waitFor(() => expect(f).toHaveBeenCalledTimes(2));
    const [, otra] = f.mock.calls[1] as unknown as [string, RequestInit];
    expect(JSON.parse(String(otra.body)).pagina).toMatchObject(['cuentas', { titulo: 'Fuera, por sitio', por: 'lugar' }]);
  });

  it('si Claude no puede, lo dice y no se queda pensando', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Falta la clave' }), { status: 501 })));
    render(<MoneyView data={MUESTRA} />);
    fireEvent.click(screen.getByRole('button', { name: '¿Gasto más de lo que gano?' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Falta la clave');
    expect(screen.queryByText('Mirando tus números…')).toBeNull();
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
    render(<MoneyView data={{ ...MUESTRA, cuentas: [], tarjetas: [], ordenDePago: [], gastos: [], movimientos: [], recurrentes: [], vencimientos: [], avisos: [], metas: [], meses: [], topes: {}, topeDelSuper: 0, ingresosDelAnio: {}, debes: 0, esencialAlMes: 0 }} />);
    expect(screen.getByRole('button', { name: 'Apuntar mi primera cuenta' })).toBeInTheDocument();
  });
});
