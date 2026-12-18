// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Pausar y reanudar un recibo por la ruta del recibo (PATCH { paused }). Qué
 * cobros caen en una pausa lo prueba lib/pausa-pagos.test.ts; aquí, lo que la
 * ruta manda a la base y lo que devuelve a la pantalla.
 *
 * Nombres e importes inventados: el repo es público.
 */

type Llamada = { partes: readonly string[]; q: string; v: unknown[] };
let llamadas: Llamada[] = [];

/** Una suscripción de $25 del día 10, al día hasta noviembre. */
const SUSCRIPCION = {
  id: 'p1', name: 'Streaming', amount: '25.00', currency: 'USD', due_day: 10,
  frequency: 'monthly', anchor_month: null, is_active: true, user_id: 'u1',
  created_at: '2026-09-01T12:00:00.000Z', updated_at: '2026-09-01T12:00:00.000Z',
  paused_at: null, pausas: [],
};
const pago = (month: number) => ({ payment_id: 'p1', month, year: 2026, amount: '25.00', actual_amount: null, paid_at: `2026-${String(month).padStart(2, '0')}-09T12:00:00.000Z` });
let fila: Record<string, unknown> = SUSCRIPCION;
let pagos: Record<string, unknown>[] = [];

vi.mock('@/lib/db', () => ({
  sql: vi.fn(async (partes: TemplateStringsArray, ...v: unknown[]) => {
    const q = partes.join('?').replace(/\s+/g, ' ').trim();
    llamadas.push({ partes: [...partes], q, v });
    if (q.startsWith('SELECT * FROM monthly_payments') || q.startsWith('UPDATE monthly_payments')) return [fila];
    if (q.includes('FROM payment_records')) return pagos;
    return [];
  }),
}));
vi.mock('@/lib/route-helpers', () => ({
  getRouteUser: async () => ({ userId: 'u1' }),
  unauthorized: () => new Response(null, { status: 401 }),
  notFound: () => new Response(null, { status: 404 }),
}));
vi.mock('@/lib/ensure-schema', () => ({ ensureExpenseScopeSchema: async () => undefined }));

const lista = await import('./route');
const uno = await import('./[id]/route');
const params = { params: Promise.resolve({ id: 'p1' }) };

const patch = (body: unknown) =>
  uno.PATCH(new NextRequest('http://localhost/api/payments/p1', { method: 'PATCH', body: JSON.stringify(body) }), params);
const actualizacion = () => llamadas.find((l) => l.q.startsWith('UPDATE monthly_payments'));
/** El valor que la consulta manda justo antes del trozo de SQL que empieza por `marca`. */
const valorAntesDe = (l: Llamada | undefined, marca: string) => {
  if (!l) return 'sin consulta';
  const i = l.partes.findIndex((t) => t.replace(/\s+/g, ' ').trimStart().startsWith(marca));
  return i > 0 ? l.v[i - 1] : 'sin marca';
};
const PAUSAR = '::boolean IS NULL THEN paused_at';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 5, 12, 0, 0)); // 5 de diciembre, antes del cobro del 10
  llamadas = [];
  fila = SUSCRIPCION;
  pagos = [pago(9), pago(10), pago(11)];
});
afterEach(() => vi.useRealTimers());

describe('PATCH /api/payments/[id] — pausar', () => {
  it('manda pausar y devuelve el recibo en pausa, sin nada que pagar este mes', async () => {
    fila = { ...SUSCRIPCION, paused_at: '2026-12-05T17:00:00.000Z' };
    const res = await patch({ paused: true });
    expect(res.status).toBe(200);
    expect(valorAntesDe(actualizacion(), PAUSAR)).toBe(true);
    const cuerpo = await res.json();
    expect(cuerpo.pausedAt).toBe('2026-12-05T17:00:00.000Z');
    expect(cuerpo.isPaidThisMonth).toBe(true);
    expect(cuerpo.unpaidMonths).toEqual([]);
  });

  it('reanudar manda false y devuelve la pausa ya terminada', async () => {
    fila = { ...SUSCRIPCION, paused_at: null, pausas: [{ desde: '2026-10-20T12:00:00+00:00', hasta: '2026-12-05T17:00:00+00:00' }] };
    pagos = [pago(9), pago(10)];
    const cuerpo = await (await patch({ paused: false })).json();
    expect(valorAntesDe(actualizacion(), PAUSAR)).toBe(false);
    expect(cuerpo.pausedAt).toBeNull();
    expect(cuerpo.pausas).toEqual([{ desde: '2026-10-20T12:00:00.000Z', hasta: '2026-12-05T17:00:00.000Z' }]);
    // Noviembre estuvo parado: no es un atraso.
    expect(cuerpo.unpaidMonths).toEqual([]);
  });

  it('un PATCH que no habla de la pausa no la toca', async () => {
    await patch({ name: 'Música' });
    expect(valorAntesDe(actualizacion(), PAUSAR)).toBeNull();
  });

  it('un valor que no es sí o no: 422 y no se escribe nada', async () => {
    const res = await patch({ paused: 'sí' });
    expect(res.status).toBe(422);
    expect(actualizacion()).toBeUndefined();
  });

  it('pausar borra el «posponer»: al reanudar no saltaría un aviso viejo', async () => {
    await patch({ paused: true });
    expect(valorAntesDe(actualizacion(), '::boolean IS TRUE THEN NULL ELSE snoozed_until')).toBe(true);
  });
});

describe('GET /api/payments — la lista trae la pausa', () => {
  it('cada recibo dice desde cuándo está en pausa y sus pausas terminadas', async () => {
    fila = { ...SUSCRIPCION, paused_at: new Date('2026-12-01T12:00:00.000Z') };
    const [recibo] = await (await lista.GET(new NextRequest('http://localhost/api/payments'))).json();
    expect(recibo.pausedAt).toBe('2026-12-01T12:00:00.000Z');
    expect(recibo.pausas).toEqual([]);
    expect(recibo.isPaidThisMonth).toBe(true);
  });

  it('un recibo sin pausa sigue igual', async () => {
    const [recibo] = await (await lista.GET(new NextRequest('http://localhost/api/payments'))).json();
    expect(recibo.pausedAt).toBeNull();
    expect(recibo.isPaidThisMonth).toBe(false);
  });
});
