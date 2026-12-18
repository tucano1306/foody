// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * «Pagado» y «Desmarcar» con un recibo que no es mensual: que el pago caiga
 * en un mes de cobro y que desmarcar deshaga ese mismo mes. Qué mes es cada
 * uno lo prueba lib/payment-aggregates.test.ts; aquí, lo que la ruta escribe.
 *
 * Nombres e importes inventados: el repo es público.
 */

type Llamada = { q: string; v: unknown[] };
let llamadas: Llamada[] = [];
let pago: Record<string, unknown> | null = null;
let pagados: { month: number; year: number }[] = [];

vi.mock('@/lib/db', () => ({
  sql: vi.fn(async (partes: TemplateStringsArray, ...v: unknown[]) => {
    const q = partes.join('?').replace(/\s+/g, ' ').trim();
    llamadas.push({ q, v });
    if (q.startsWith('SELECT * FROM monthly_payments') || q.startsWith('SELECT frequency, anchor_month')) {
      return pago ? [pago] : [];
    }
    if (q.startsWith('SELECT month, year FROM payment_records')) return pagados;
    if (q.startsWith('INSERT INTO payment_records')) return [{ id: 'r1' }];
    if (q.startsWith('DELETE FROM payment_records')) {
      // Solo devuelve fila si ese mes estaba pagado, como Postgres.
      const [, , month, year] = v;
      return pagados.some((p) => p.month === month && p.year === year) ? [{ amount: '40.00', actual_amount: null }] : [];
    }
    return [];
  }),
}));
vi.mock('@/lib/route-helpers', () => ({
  getRouteUser: async () => ({ userId: 'u1' }),
  unauthorized: () => new Response(null, { status: 401 }),
  notFound: () => new Response(null, { status: 404 }),
}));
vi.mock('@/lib/web-push', () => ({ sendWebPush: vi.fn() }));
vi.mock('@/lib/computo/programar', () => ({ programarSyncComputo: vi.fn() }));

const { POST, DELETE } = await import('./route');

/** Un seguro semestral (octubre y abril, día 12) que antes fue mensual. */
const SEMESTRAL = {
  id: 'p1',
  name: 'Seguro',
  amount: '40.00',
  currency: 'USD',
  due_day: 12,
  frequency: 'semiannual',
  anchor_month: 10,
  created_at: '2026-08-20T12:00:00.000Z',
};
const HISTORIA = [{ month: 8, year: 2026 }, { month: 9, year: 2026 }, { month: 10, year: 2026 }];

const el = (y: number, m: number, d: number) => vi.setSystemTime(new Date(y, m - 1, d, 12, 0, 0));
const contexto = { params: Promise.resolve({ id: 'p1' }) };
const pagar = async () => {
  const req = new NextRequest('http://localhost/api/payments/p1/mark-paid', { method: 'POST', body: '{}' });
  return (await POST(req, contexto)).json();
};
const desmarcar = async () => DELETE(new NextRequest('http://localhost/api/payments/p1/mark-paid', { method: 'DELETE' }), contexto);
const mesEscrito = () => llamadas.find((l) => l.q.startsWith('INSERT INTO payment_records'))?.v.slice(1, 3);
/** Los meses que la ruta intenta borrar, en orden. */
const mesesBorrados = () => llamadas.filter((l) => l.q.startsWith('DELETE FROM payment_records')).map((l) => l.v.slice(2, 4));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  llamadas = [];
  pago = { ...SEMESTRAL };
  pagados = [...HISTORIA];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('POST mark-paid — el mes que salda', () => {
  it('un semestral pagado en abril va a abril, no a noviembre', async () => {
    el(2027, 4, 5);
    expect(await pagar()).toMatchObject({ targetMonth: 4, targetYear: 2027 });
    expect(mesEscrito()).toEqual([4, 2027]);
  });

  it('en un mes que no le toca, el pago es el del próximo cobro', async () => {
    el(2026, 12, 1);
    expect(await pagar()).toMatchObject({ targetMonth: 4, targetYear: 2027 });
  });

  it('un mensual sigue saldando el mes más antiguo sin pagar', async () => {
    pago = { ...SEMESTRAL, frequency: 'monthly', anchor_month: null };
    el(2026, 12, 1);
    expect(await pagar()).toMatchObject({ targetMonth: 11, targetYear: 2026 });
  });
});

describe('DELETE mark-paid — lo que deshace «Desmarcar»', () => {
  it('un mensual: este mes, como siempre', async () => {
    pago = { ...SEMESTRAL, frequency: 'monthly', anchor_month: null };
    pagados = [...HISTORIA, { month: 11, year: 2026 }];
    el(2026, 11, 20);
    expect(await (await desmarcar()).json()).toEqual({ removed: true, amount: 40 });
    expect(mesesBorrados()).toEqual([[11, 2026]]);
  });

  it('un semestral en su mes: ese mes', async () => {
    pagados = [...HISTORIA, { month: 4, year: 2027 }];
    el(2027, 4, 20);
    expect(await (await desmarcar()).json()).toEqual({ removed: true, amount: 40 });
    expect(mesesBorrados()).toEqual([[4, 2027]]);
  });

  it('un semestral fuera de su mes: el próximo cobro pagado por adelantado', async () => {
    pagados = [...HISTORIA, { month: 4, year: 2027 }];
    el(2026, 12, 1);
    expect(await (await desmarcar()).json()).toEqual({ removed: true, amount: 40 });
    expect(mesesBorrados()).toEqual([[12, 2026], [4, 2027]]);
  });

  it('fuera de su mes, con un pago apuntado este mes (de antes): quita ese y deja el adelantado', async () => {
    // Antes «Pagado» apuntaba en el mes en curso aunque no tocara, y la hoja lo
    // enseña como «Pagado este mes»: desmarcar tiene que quitar justo ese.
    pagados = [...HISTORIA, { month: 12, year: 2026 }, { month: 4, year: 2027 }];
    el(2026, 12, 1);
    expect(await (await desmarcar()).json()).toEqual({ removed: true, amount: 40 });
    expect(mesesBorrados()).toEqual([[12, 2026]]);
  });

  it('fuera de su mes y sin nada pagado que quitar: lo dice', async () => {
    el(2026, 12, 1);
    expect(await (await desmarcar()).json()).toEqual({ removed: false, amount: 0 });
  });

  it('un recibo que no es suyo: 404 y no se borra nada', async () => {
    pago = null;
    el(2026, 12, 1);
    expect((await desmarcar()).status).toBe(404);
    expect(mesesBorrados()).toEqual([]);
  });
});

describe('POST mark-paid — un recibo en pausa', () => {
  /** El mismo recibo como mensual del día 12, en pausa desde el 20 de noviembre. */
  const PAUSADO = { ...SEMESTRAL, frequency: 'monthly', anchor_month: null, paused_at: '2026-11-20T12:00:00.000Z', pausas: [] };

  it('sin atrasos no hay nada que pagar: 409 y no se escribe nada', async () => {
    pago = { ...PAUSADO };
    pagados = [...HISTORIA, { month: 11, year: 2026 }];
    el(2026, 12, 14);
    const req = new NextRequest('http://localhost/api/payments/p1/mark-paid', { method: 'POST', body: '{}' });
    const res = await POST(req, contexto);
    expect(res.status).toBe(409);
    expect((await res.json()).message).toBe('Este pago está en pausa. Reanúdalo para pagarlo.');
    expect(mesEscrito()).toBeUndefined();
  });

  it('con un atraso de antes de pausar, el pago salda ese atraso', async () => {
    // Noviembre vencía el 12, antes de pausar el 20, y no se pagó.
    pago = { ...PAUSADO };
    pagados = [...HISTORIA];
    el(2026, 12, 14);
    expect(await pagar()).toMatchObject({ targetMonth: 11, targetYear: 2026 });
    expect(mesEscrito()).toEqual([11, 2026]);
  });

  it('reanudado, el pago no va a un mes que estuvo parado', async () => {
    // Parado del 20 de octubre al 1 de diciembre: noviembre no se debe.
    pago = { ...PAUSADO, paused_at: null, pausas: [{ desde: '2026-10-20T12:00:00.000Z', hasta: '2026-12-01T12:00:00.000Z' }] };
    pagados = [...HISTORIA];
    el(2026, 12, 5);
    expect(await pagar()).toMatchObject({ targetMonth: 12, targetYear: 2026 });
  });
});
