// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * El cron de los «posponer» vencidos. Pagar no quita el «posponer», así que al
 * vencer decía «¡No olvides pagarlo!» de recibos pagados mientras tanto. Ahora
 * solo insiste con los que la tarjeta sigue dando por pendientes, y limpia
 * todos los vencidos igual.
 *
 * Nombres e importes inventados: el repo es público.
 */

type Llamada = { q: string; v: unknown[] };
let llamadas: Llamada[] = [];
let filas: Record<string, unknown>[] = [];
let pagos: { payment_id: string; month: number; year: number }[] = [];

vi.mock('@/lib/db', () => ({
  sql: vi.fn(async (partes: TemplateStringsArray, ...v: unknown[]) => {
    const q = partes.join('?').replace(/\s+/g, ' ').trim();
    llamadas.push({ q, v });
    if (q.startsWith('SELECT mp.id')) return filas;
    if (q.startsWith('SELECT payment_id, month, year FROM payment_records')) return pagos;
    return [];
  }),
}));
const rechazo = vi.fn((_req: Request): Response | null => null);
vi.mock('@/lib/cron-auth', () => ({ rechazoCron: (req: Request) => rechazo(req) }));
const sendWebPush = vi.fn();
vi.mock('@/lib/web-push', () => ({ sendWebPush: (...a: unknown[]) => sendWebPush(...a) }));

const { GET } = await import('./route');

const SUSCRIPCION = { endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } };
/** Un alquiler del día 15, dado de alta en agosto de 2026, con el «posponer» ya vencido. */
const recibo = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  name: 'Alquiler',
  user_id: 'u1',
  created_at: '2026-08-20T12:00:00.000Z',
  due_day: 15,
  frequency: 'monthly',
  anchor_month: null,
  push_subscription: SUSCRIPCION,
  ...over,
});
const pagado = (month: number, year: number, payment_id = 'p1') => ({ payment_id, month, year });
const AGO_OCT = [pagado(8, 2026), pagado(9, 2026), pagado(10, 2026)];

const correrEl = async (y: number, m: number, d: number) => {
  vi.setSystemTime(new Date(y, m - 1, d, 9, 0, 0));
  return (await GET(new NextRequest('http://localhost/api/cron/payments-reminder'))).json();
};
const limpiados = () =>
  llamadas.filter((l) => l.q.startsWith('UPDATE monthly_payments SET snoozed_until = NULL')).map((l) => l.v[0]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  llamadas = [];
  filas = [recibo()];
  pagos = [];
  sendWebPush.mockReset().mockResolvedValue({ ok: true, gone: false });
  rechazo.mockReset().mockReturnValue(null);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GET /api/cron/payments-reminder — no insiste con lo ya pagado', () => {
  it('sin pagar, insiste y limpia el «posponer»', async () => {
    pagos = AGO_OCT;
    expect(await correrEl(2026, 11, 20)).toEqual({ notified: 1, cleared: 1 });
    expect(sendWebPush).toHaveBeenCalledWith(
      SUSCRIPCION,
      expect.objectContaining({ body: 'El recordatorio de "Alquiler" que pospusiste ya venció. ¡No olvides pagarlo!' }),
    );
    expect(limpiados()).toEqual([['p1']]);
  });

  it('pagado mientras tanto, no insiste, pero limpia el «posponer» igual', async () => {
    pagos = [...AGO_OCT, pagado(11, 2026)];
    expect(await correrEl(2026, 11, 20)).toEqual({ notified: 0, cleared: 1 });
    expect(sendWebPush).not.toHaveBeenCalled();
    expect(limpiados()).toEqual([['p1']]);
  });

  it('con un atraso viejo sigue insistiendo, aunque este mes esté pagado', async () => {
    pagos = [pagado(8, 2026), pagado(9, 2026), pagado(11, 2026)];
    expect(await correrEl(2026, 11, 20)).toMatchObject({ notified: 1 });
  });

  it('el cobro de este mes, aún sin vencer, cuenta: la tarjeta lo enseña sin pagar', async () => {
    filas = [recibo({ due_day: 25 })];
    pagos = AGO_OCT;
    expect(await correrEl(2026, 11, 20)).toMatchObject({ notified: 1 });
  });

  it('un semestral con su cobro pagado, en un mes que no le toca, no recibe nada', async () => {
    filas = [recibo({ name: 'Seguro', due_day: 14, frequency: 'semiannual', anchor_month: 10 })];
    pagos = [pagado(10, 2026)];
    expect(await correrEl(2026, 11, 20)).toEqual({ notified: 0, cleared: 1 });
    expect(sendWebPush).not.toHaveBeenCalled();
  });

  it('de dos recibos, solo insiste con el que falta, y lee los pagos una vez', async () => {
    filas = [recibo(), recibo({ id: 'p2', name: 'Gimnasio' })];
    pagos = [...AGO_OCT, pagado(11, 2026), pagado(8, 2026, 'p2'), pagado(9, 2026, 'p2'), pagado(10, 2026, 'p2')];
    expect(await correrEl(2026, 11, 20)).toEqual({ notified: 1, cleared: 2 });
    expect(sendWebPush).toHaveBeenCalledTimes(1);
    expect(sendWebPush).toHaveBeenCalledWith(
      SUSCRIPCION,
      expect.objectContaining({ body: 'El recordatorio de "Gimnasio" que pospusiste ya venció. ¡No olvides pagarlo!' }),
    );
    const lecturas = llamadas.filter((l) => l.q.startsWith('SELECT payment_id, month, year FROM payment_records'));
    expect(lecturas).toHaveLength(1);
    expect(lecturas[0].q).toContain("status = 'paid'");
    expect(lecturas[0].v).toEqual([['p1', 'p2']]);
  });

  it('la consulta trae lo que hace falta para contar los atrasos', async () => {
    await correrEl(2026, 11, 20);
    const consulta = llamadas.find((l) => l.q.startsWith('SELECT mp.id'))?.q ?? '';
    for (const columna of ['mp.created_at', 'mp.due_day', 'mp.frequency', 'mp.anchor_month']) {
      expect(consulta).toContain(columna);
    }
  });

  it('sin pospuestos vencidos no lee nada más', async () => {
    filas = [];
    expect(await correrEl(2026, 11, 20)).toEqual({ notified: 0, cleared: 0 });
    expect(llamadas).toHaveLength(1);
  });
});

describe('GET /api/cron/payments-reminder — recibos en pausa', () => {
  it('no lee los recibos en pausa y trae sus pausas terminadas', async () => {
    await correrEl(2026, 11, 20);
    const consulta = llamadas.find((l) => l.q.startsWith('SELECT mp.id'))?.q ?? '';
    expect(consulta).toContain('mp.paused_at IS NULL');
    expect(consulta).toContain('mp.pausas');
  });

  it('reanudado: los meses que estuvo parado no cuentan como pendientes', async () => {
    // Parado del 1 de septiembre al 1 de noviembre, sin pagos en esos meses,
    // y noviembre ya pagado: no queda nada por recordar.
    filas = [recibo({ pausas: [{ desde: '2026-09-01T12:00:00.000Z', hasta: '2026-11-01T12:00:00.000Z' }] })];
    pagos = [pagado(8, 2026), pagado(11, 2026)];
    expect(await correrEl(2026, 11, 20)).toEqual({ notified: 0, cleared: 1 });
    expect(sendWebPush).not.toHaveBeenCalled();
  });
});
