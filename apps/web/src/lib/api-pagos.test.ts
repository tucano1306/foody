// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `api.payments.list`, lo que carga la pantalla de Pagos (un Server Component,
 * sin pasar por /api/payments). Cuenta con la frecuencia del recibo y dice si
 * el próximo cobro ya está pagado por adelantado (`cicloPagado`), que es lo que
 * la hoja de detalle necesita fuera de su mes.
 *
 * Nombres e importes inventados: el repo es público.
 */

/** Un seguro de cada 6 meses, cobrado el 14 de abril y de octubre. */
const SEGURO = {
  id: 'p1', name: 'Seguro', amount: '90.00', currency: 'USD', due_day: 14,
  frequency: 'semiannual', anchor_month: 4, is_active: true, user_id: 'u1',
  created_at: '2026-08-20T12:00:00.000Z', updated_at: '2026-08-20T12:00:00.000Z',
};
const pagado = (month: number, year: number) => ({
  payment_id: 'p1', month, year, amount: '90.00', actual_amount: null, paid_at: '2026-10-14T12:00:00.000Z',
});
let pagos: Record<string, unknown>[] = [];

vi.mock('./session', () => ({ getSession: async () => ({ isLoggedIn: true, userId: 'u1' }) }));
vi.mock('./db', () => ({
  sql: vi.fn(async (partes: TemplateStringsArray) => {
    const q = partes.join('?').replace(/\s+/g, ' ').trim();
    if (q.startsWith('SELECT household_id FROM users')) return [{ household_id: null }];
    if (q.startsWith('SELECT * FROM monthly_payments')) return [SEGURO];
    if (q.startsWith('SELECT payment_id, month, year, amount')) return pagos;
    return [];
  }),
}));

const { api } = await import('./api');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 1, 12)); // 1 de diciembre: no le toca
  pagos = [pagado(10, 2026)];
});
afterEach(() => vi.useRealTimers());

describe('api.payments.list — recibos de cada varios meses', () => {
  it('fuera de su mes: al día, sin atrasos y sin el próximo cobro pagado', async () => {
    const [seguro] = await api.payments.list();
    expect(seguro).toMatchObject({ isPaidThisMonth: true, cicloPagado: false, unpaidMonths: [], missedMonths: 0 });
    expect(seguro.daysUntilDue).toBe(134); // el 14 de abril
  });

  it('con el cobro de abril pagado por adelantado lo dice', async () => {
    pagos = [pagado(10, 2026), pagado(4, 2027)];
    const [seguro] = await api.payments.list();
    expect(seguro).toMatchObject({ isPaidThisMonth: true, cicloPagado: true });
    // Lo que viene es el cobro siguiente: el 14 de octubre de 2027.
    expect(seguro.daysUntilDue).toBe(317);
    expect(new Date(seguro.nextDueDate!).getMonth() + 1).toBe(10);
  });

  it('en su mes, sin pagar, es su atraso y no hay ciclo pagado', async () => {
    vi.setSystemTime(new Date(2027, 3, 20, 12));
    const [seguro] = await api.payments.list();
    expect(seguro).toMatchObject({ isPaidThisMonth: false, cicloPagado: false, unpaidMonths: [{ month: 4, year: 2027 }] });
  });
});
