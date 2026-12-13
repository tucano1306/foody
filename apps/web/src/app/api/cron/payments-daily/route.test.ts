// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * El cron diario de pagos con un recibo del día 31: que el pago automático se
 * registre el último día de los meses cortos, en el mes que toca, y que no
 * anuncie un cobro que no hizo. Las fechas las prueba lib/cron-pagos.test.ts;
 * aquí, lo que el cron escribe y lo que avisa.
 *
 * Nombres e importes inventados: el repo es público.
 */

type Llamada = { q: string; v: unknown[] };
let llamadas: Llamada[] = [];
let filas: Record<string, unknown>[] = [];
let yaRegistrado = false;
/** Los registros pagados que hay en la base. */
let pagos: { payment_id: string; month: number; year: number }[] = [];

vi.mock('@/lib/db', () => ({
  sql: vi.fn(async (partes: TemplateStringsArray, ...v: unknown[]) => {
    const q = partes.join('?').replace(/\s+/g, ' ').trim();
    llamadas.push({ q, v });
    if (q.startsWith('SELECT mp.id')) return filas;
    if (q.startsWith('SELECT payment_id, month, year FROM payment_records')) return pagos;
    // Como Postgres: un INSERT sin RETURNING no devuelve filas, y con
    // ON CONFLICT DO NOTHING tampoco cuando el mes ya tenía su registro.
    if (q.startsWith('INSERT INTO payment_records')) {
      return q.includes('RETURNING') && !yaRegistrado ? [{ id: 'r1' }] : [];
    }
    return [];
  }),
}));
const rechazo = vi.fn((_req: Request): Response | null => null);
vi.mock('@/lib/cron-auth', () => ({ rechazoCron: (req: Request) => rechazo(req) }));
const sendWebPush = vi.fn();
vi.mock('@/lib/web-push', () => ({ sendWebPush: (...a: unknown[]) => sendWebPush(...a) }));

const { GET } = await import('./route');

const SUSCRIPCION = { endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } };
const recibo = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  name: 'Seguro',
  amount: '40.00',
  currency: 'USD',
  due_day: 31,
  frequency: 'monthly',
  anchor_month: null,
  notification_days_before: 3,
  snoozed_until: null,
  is_auto_pay: true,
  user_id: 'u1',
  push_subscription: SUSCRIPCION,
  ...over,
});

/** El cron corre a las 9:00; la fecha se da en hora local, como la lee la ruta. */
const correrEl = async (y: number, m: number, d: number) => {
  vi.setSystemTime(new Date(y, m - 1, d, 9, 0, 0));
  return (await GET(new NextRequest('http://localhost/api/cron/payments-daily'))).json();
};
const registros = () => llamadas.filter((l) => l.q.startsWith('INSERT INTO payment_records'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  llamadas = [];
  filas = [recibo()];
  yaRegistrado = false;
  pagos = [];
  sendWebPush.mockReset().mockResolvedValue({ ok: true, gone: false });
  rechazo.mockReset().mockReturnValue(null);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GET /api/cron/payments-daily — pago automático del día 31', () => {
  it('el 30 de noviembre lo registra como pagado, y como noviembre', async () => {
    expect(await correrEl(2026, 11, 30)).toEqual({ checked: 1, sent: 0, skipped: 0, autoPaid: 1 });
    expect(registros()).toHaveLength(1);
    expect(registros()[0].v).toEqual(['p1', 11, 2026, '40.00', 'u1']);
    expect(sendWebPush).toHaveBeenCalledWith(
      SUSCRIPCION,
      expect.objectContaining({ title: '✅ Pago automático registrado' }),
    );
  });

  it('en febrero, el 28', async () => {
    await correrEl(2027, 2, 28);
    expect(registros()[0].v).toEqual(['p1', 2, 2027, '40.00', 'u1']);
  });

  it('en un mes de 31 días espera al 31: no lo registra un día antes', async () => {
    await correrEl(2026, 10, 30);
    expect(registros()).toHaveLength(0);
    await correrEl(2026, 10, 31);
    expect(registros()[0].v).toEqual(['p1', 10, 2026, '40.00', 'u1']);
  });

  it('si ya estaba marcado a mano, no anuncia un cobro que no hizo', async () => {
    yaRegistrado = true;
    expect(await correrEl(2026, 11, 30)).toEqual({ checked: 1, sent: 0, skipped: 1, autoPaid: 0 });
    expect(sendWebPush).not.toHaveBeenCalled();
  });

  it('sin pago automático, el aviso del 30 de noviembre dice que vence HOY', async () => {
    filas = [recibo({ is_auto_pay: false })];
    expect(await correrEl(2026, 11, 30)).toEqual({ checked: 1, sent: 1, skipped: 0, autoPaid: 0 });
    expect(registros()).toHaveLength(0);
    expect(sendWebPush).toHaveBeenCalledWith(
      SUSCRIPCION,
      expect.objectContaining({ body: '¡Seguro vence HOY! Monto: USD 40.00' }),
    );
  });
});

/**
 * El aviso de «vence en N días» miraba solo la fecha: un recibo pagado a mano
 * antes de su día seguía recibiéndolo. Ahora se mira si ESE cobro ya tiene su
 * pago.
 */
describe('GET /api/cron/payments-daily — no recuerda lo ya pagado', () => {
  const pagado = (month: number, year: number, payment_id = 'p1') => ({ payment_id, month, year });
  const cuerpos = () => sendWebPush.mock.calls.map((c) => (c[1] as { body: string }).body);

  beforeEach(() => {
    filas = [recibo({ is_auto_pay: false })];
  });

  it('pagado a mano antes de su día, no avisa de que vence', async () => {
    pagos = [pagado(11, 2026)];
    expect(await correrEl(2026, 11, 28)).toEqual({ checked: 1, sent: 0, skipped: 1, autoPaid: 0 });
    expect(sendWebPush).not.toHaveBeenCalled();
  });

  it('sin pagar, el mismo día sí avisa', async () => {
    expect(await correrEl(2026, 11, 28)).toEqual({ checked: 1, sent: 1, skipped: 0, autoPaid: 0 });
    expect(cuerpos()).toEqual(['Seguro vence en 2 días. Monto: USD 40.00']);
  });

  it('el mes pasado pagado no calla el aviso de este mes', async () => {
    pagos = [pagado(10, 2026)];
    expect(await correrEl(2026, 11, 28)).toMatchObject({ sent: 1 });
  });

  it('un semestral pagado por adelantado no recibe el aviso de su cobro', async () => {
    // Junio y diciembre, el día 2. El 30 de noviembre el cobro es el 2 de
    // diciembre, y un «Pagado» en noviembre ya lo dejó en diciembre.
    filas = [recibo({ is_auto_pay: false, due_day: 2, frequency: 'semiannual', anchor_month: 6 })];
    pagos = [pagado(12, 2026)];
    expect(await correrEl(2026, 11, 30)).toMatchObject({ sent: 0, skipped: 1 });
    pagos = [];
    expect(await correrEl(2026, 11, 30)).toMatchObject({ sent: 1 });
    expect(cuerpos()).toEqual(['Seguro vence en 2 días. Monto: USD 40.00']);
  });

  it('el 31 de diciembre mira el cobro de enero del año que viene, no el de este', async () => {
    filas = [recibo({ is_auto_pay: false, due_day: 3 })];
    pagos = [pagado(1, 2026)];
    expect(await correrEl(2026, 12, 31)).toMatchObject({ sent: 1 });
    pagos = [pagado(1, 2027)];
    expect(await correrEl(2026, 12, 31)).toMatchObject({ sent: 0, skipped: 1 });
  });

  it('cada recibo mira lo suyo: el pago de otro no lo calla', async () => {
    filas = [recibo({ is_auto_pay: false }), recibo({ id: 'p2', name: 'Gimnasio', is_auto_pay: false })];
    pagos = [pagado(11, 2026, 'p2')];
    expect(await correrEl(2026, 11, 28)).toMatchObject({ checked: 2, sent: 1, skipped: 1 });
    expect(cuerpos()).toEqual(['Seguro vence en 2 días. Monto: USD 40.00']);
  });

  it('lee los pagos de este mes y del siguiente, de una vez para todos', async () => {
    filas = [recibo({ is_auto_pay: false }), recibo({ id: 'p2', is_auto_pay: false })];
    await correrEl(2026, 12, 31);
    const lecturas = llamadas.filter((l) => l.q.startsWith('SELECT payment_id, month, year FROM payment_records'));
    expect(lecturas).toHaveLength(1);
    expect(lecturas[0].q).toContain("status = 'paid'");
    expect(lecturas[0].v).toEqual([['p1', 'p2'], 2026, 12, 2027, 1]);
  });
});

describe('GET /api/cron/payments-daily — recibos en pausa', () => {
  it('ni avisa ni registra el pago automático de un recibo en pausa: no los lee', async () => {
    await correrEl(2026, 11, 30);
    const consulta = llamadas.find((l) => l.q.startsWith('SELECT mp.id'))?.q ?? '';
    expect(consulta).toContain('mp.paused_at IS NULL');
  });
});
