// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Las rutas de /api/payments cuentan los agregados con la frecuencia del
 * recibo, como la pantalla. Antes, editar un semestral desde su hoja (PATCH)
 * lo devolvía «sin pagar» fuera de su mes, con atrasos falsos.
 *
 * Nombres e importes inventados: el repo es público.
 */

const SEGURO = {
  id: 'p1', name: 'Seguro', amount: '90.00', currency: 'USD', due_day: 14,
  frequency: 'semiannual', anchor_month: 10, is_active: true, user_id: 'u1',
  created_at: '2026-08-20T12:00:00.000Z', updated_at: '2026-08-20T12:00:00.000Z',
};
const OCTUBRE = { payment_id: 'p1', month: 10, year: 2026, amount: '90.00', actual_amount: null, paid_at: '2026-10-14T12:00:00.000Z' };
const ABRIL_ADELANTADO = { ...OCTUBRE, month: 4, year: 2027, paid_at: '2026-11-25T12:00:00.000Z' };
let fila: Record<string, unknown> = SEGURO;
let pagos: Record<string, unknown>[] = [OCTUBRE];

vi.mock('@/lib/db', () => ({
  sql: vi.fn(async (partes: TemplateStringsArray) => {
    const q = partes.join('?').replace(/\s+/g, ' ').trim();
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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 1, 12, 0, 0)); // 1 de diciembre: no le toca
  fila = SEGURO;
  pagos = [OCTUBRE];
});
afterEach(() => vi.useRealTimers());

// Al día en diciembre: el próximo cobro es el 14 de abril, a 134 días.
const AL_DIA = { isPaidThisMonth: true, cicloPagado: false, unpaidMonths: [], missedMonths: 0, accumulatedDebt: 0, daysUntilDue: 134 };

describe('/api/payments — agregados con la frecuencia', () => {
  it('PATCH de un semestral fuera de su mes: al día, sin atrasos falsos', async () => {
    const req = new NextRequest('http://localhost/api/payments/p1', { method: 'PATCH', body: JSON.stringify({ name: 'Seguro' }) });
    expect(await (await uno.PATCH(req, params)).json()).toMatchObject(AL_DIA);
  });

  it('GET de uno y GET de la lista, igual', async () => {
    expect(await (await uno.GET(new NextRequest('http://localhost/api/payments/p1'), params)).json()).toMatchObject(AL_DIA);
    expect((await (await lista.GET(new NextRequest('http://localhost/api/payments'))).json())[0]).toMatchObject(AL_DIA);
  });

  it('en su mes de cobro, sin pagar: el atraso es ese mes, según su mes de anclaje', async () => {
    // 20 de abril de 2027: abril le toca (anclado en octubre) y el 14 ya pasó.
    // Sin el ancla, el semestral caería en enero y julio, y el atraso sería enero.
    vi.setSystemTime(new Date(2027, 3, 20, 12, 0, 0));
    const ABRIL = { isPaidThisMonth: false, missedMonths: 1, unpaidMonths: [{ month: 4, year: 2027 }] };
    const req = new NextRequest('http://localhost/api/payments/p1', { method: 'PATCH', body: JSON.stringify({ name: 'Seguro' }) });
    expect(await (await uno.PATCH(req, params)).json()).toMatchObject(ABRIL);
    expect(await (await uno.GET(new NextRequest('http://localhost/api/payments/p1'), params)).json()).toMatchObject(ABRIL);
    expect((await (await lista.GET(new NextRequest('http://localhost/api/payments'))).json())[0]).toMatchObject(ABRIL);
  });

  it('dicen si el próximo cobro está pagado por adelantado', async () => {
    pagos = [OCTUBRE, ABRIL_ADELANTADO];
    // Abril ya pagado: lo que viene es el 14 de octubre de 2027, a 317 días.
    const ADELANTADO = { ...AL_DIA, cicloPagado: true, daysUntilDue: 317 };
    const req = new NextRequest('http://localhost/api/payments/p1', { method: 'PATCH', body: JSON.stringify({ name: 'Seguro' }) });
    const respuestas = [
      await (await uno.PATCH(req, params)).json(),
      await (await uno.GET(new NextRequest('http://localhost/api/payments/p1'), params)).json(),
      (await (await lista.GET(new NextRequest('http://localhost/api/payments'))).json())[0],
    ] as { nextDueDate: string }[];
    for (const r of respuestas) {
      expect(r).toMatchObject(ADELANTADO);
      expect(new Date(r.nextDueDate).getMonth() + 1).toBe(10);
    }
  });

  it('un mensual sigue contando sus meses sin pagar', async () => {
    fila = { ...SEGURO, frequency: 'monthly', anchor_month: null };
    const r = await (await uno.GET(new NextRequest('http://localhost/api/payments/p1'), params)).json();
    expect(r).toMatchObject({ isPaidThisMonth: false, missedMonths: 3 }); // agosto, septiembre y noviembre
  });
});
