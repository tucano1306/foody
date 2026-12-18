// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Las rutas del ahorro: qué aceptan y qué rechazan. La base no se toca: las
 * funciones de `ahorro-data` están cambiadas por espías.
 */

let usuario: { userId: string } | null = { userId: 'dueno' };
const apuntarSaldo = vi.fn();
const borrarSaldo = vi.fn();
const ticketsDelMes = vi.fn();

vi.mock('@/lib/route-helpers', () => ({
  getRouteUser: async () => usuario,
  unauthorized: () => new Response(null, { status: 401 }),
  notFound: () => new Response(null, { status: 404 }),
}));
vi.mock('@/lib/ahorro-data', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ahorro-data')>()),
  hoyEnMiami: () => '2026-12-17',
  apuntarSaldo: (...args: unknown[]) => apuntarSaldo(...args),
  borrarSaldo: (...args: unknown[]) => borrarSaldo(...args),
  ticketsDelMes: (...args: unknown[]) => ticketsDelMes(...args),
}));

const { POST } = await import('./route');
const { DELETE } = await import('./[id]/route');
const { GET } = await import('../mes/route');

const URL = 'http://localhost/api/finance/ahorro/saldos';
const pedir = (cuerpo: unknown) =>
  new NextRequest(URL, { method: 'POST', body: typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo) });
const ID = '0f1e2d3c-4b5a-4968-8776-655443322110';
const conId = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  usuario = { userId: 'dueno' };
  apuntarSaldo.mockReset().mockImplementation(async (_u: string, s: { id: string; dia: string; monto: number }) => s);
  borrarSaldo.mockReset().mockResolvedValue(true);
  ticketsDelMes.mockReset().mockResolvedValue([]);
});

describe('POST /api/finance/ahorro/saldos', () => {
  it('sin fecha, apunta hoy en Miami, al centavo', async () => {
    const res = await POST(pedir({ monto: 1234.567 }));
    expect(res.status).toBe(201);
    expect(apuntarSaldo).toHaveBeenCalledWith('dueno', expect.objectContaining({ dia: '2026-12-17', monto: 1234.57 }));
  });

  it('acepta un día de antes', async () => {
    expect((await POST(pedir({ monto: 500, dia: '2026-11-01' }))).status).toBe(201);
    expect(apuntarSaldo).toHaveBeenCalledWith('dueno', expect.objectContaining({ dia: '2026-11-01' }));
  });

  it('rechaza cifras que no son un saldo', async () => {
    for (const monto of [-5, Number.NaN, '300', null, 100_000_000]) {
      expect((await POST(pedir({ monto }))).status).toBe(422);
    }
    expect(apuntarSaldo).not.toHaveBeenCalled();
  });

  it('rechaza fechas que no existen o que aún no llegan', async () => {
    for (const dia of ['2026-02-31', '17/12/2026', '2026-12-18']) {
      expect((await POST(pedir({ monto: 10, dia }))).status).toBe(422);
    }
    expect(apuntarSaldo).not.toHaveBeenCalled();
  });

  it('JSON roto es 400 y sin sesión es 401', async () => {
    expect((await POST(pedir('{'))).status).toBe(400);
    usuario = null;
    expect((await POST(pedir({ monto: 10 }))).status).toBe(401);
  });
});

describe('DELETE /api/finance/ahorro/saldos/:id', () => {
  it('quita el saldo del usuario', async () => {
    const res = await DELETE(new NextRequest(`${URL}/${ID}`, { method: 'DELETE' }), conId(ID));
    expect(res.status).toBe(200);
    expect(borrarSaldo).toHaveBeenCalledWith('dueno', ID);
  });

  it('uno ajeno o que ya no está es 404', async () => {
    borrarSaldo.mockResolvedValue(false);
    expect((await DELETE(new NextRequest(`${URL}/${ID}`, { method: 'DELETE' }), conId(ID))).status).toBe(404);
  });

  it('un id que no es UUID ni llega a la base', async () => {
    expect((await DELETE(new NextRequest(`${URL}/x`, { method: 'DELETE' }), conId('x'))).status).toBe(404);
    expect(borrarSaldo).not.toHaveBeenCalled();
  });
});

describe('GET /api/finance/ahorro/mes', () => {
  it('devuelve los tickets del mes pedido', async () => {
    ticketsDelMes.mockResolvedValue([{ id: 't1' }]);
    const res = await GET(new NextRequest('http://localhost/api/finance/ahorro/mes?mes=2026-11'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tickets: [{ id: 't1' }] });
    expect(ticketsDelMes).toHaveBeenCalledWith('dueno', '2026-11');
  });

  it('un mes mal escrito es 422', async () => {
    for (const mes of ['', '2026-13', '2026-1', 'noviembre']) {
      const res = await GET(new NextRequest(`http://localhost/api/finance/ahorro/mes?mes=${mes}`));
      expect(res.status).toBe(422);
    }
    expect(ticketsDelMes).not.toHaveBeenCalled();
  });
});
