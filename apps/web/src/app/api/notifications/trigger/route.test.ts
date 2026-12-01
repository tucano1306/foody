// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * «Probar notificaciones» (NotificationsTestPanel) hace la misma cuenta que el
 * cron diario: el día de cobro llevado al largo del mes y la frecuencia del
 * recibo. Antes llevaba su propia copia, sin ninguna de las dos.
 *
 * Nombres e importes inventados: el repo es público.
 */

type Llamada = { q: string; v: unknown[] };
let llamadas: Llamada[] = [];
let filas: Record<string, unknown>[] = [];
/** Los registros pagados que hay en la base. */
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
vi.mock('@/lib/route-helpers', () => ({
  getRouteUser: async () => ({ userId: 'u1' }),
  unauthorized: () => new Response(null, { status: 401 }),
}));
const sendWebPush = vi.fn();
vi.mock('@/lib/web-push', () => ({ sendWebPush: (...a: unknown[]) => sendWebPush(...a) }));

const { POST } = await import('./route');

const SUSCRIPCION = { endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } };
const recibo = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  name: 'Seguro',
  amount: '40.00',
  currency: 'USD',
  due_day: 31,
  frequency: 'monthly',
  anchor_month: null,
  created_at: '2026-08-20T12:00:00.000Z',
  notification_days_before: 3,
  snoozed_until: null,
  push_subscription: SUSCRIPCION,
  ...over,
});

const probarEl = async (y: number, m: number, d: number, { forzar = true } = {}) => {
  vi.setSystemTime(new Date(y, m - 1, d, 12, 0, 0));
  const url = `http://localhost/api/notifications/trigger${forzar ? '?force=true' : ''}`;
  return (await POST(new NextRequest(url, { method: 'POST' }))).json();
};
const cuerpos = () => sendWebPush.mock.calls.map((c) => (c[1] as { body: string }).body);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  llamadas = [];
  filas = [recibo()];
  pagos = [];
  sendWebPush.mockReset().mockResolvedValue({ ok: true, gone: false });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('POST /api/notifications/trigger — la cuenta del cron', () => {
  it('el 30 de noviembre, un recibo del 31 vence HOY', async () => {
    expect(await probarEl(2026, 11, 30)).toMatchObject({ sent: 1 });
    expect(cuerpos()).toEqual(['¡Seguro vence HOY! Monto: USD 40.00']);
  });

  it('sin forzar, el aviso cuenta hasta el último día del mes corto', async () => {
    // El 27 de noviembre faltan 3 días para el 30: entra en el aviso de 3 días.
    expect(await probarEl(2026, 11, 27, { forzar: false })).toMatchObject({ sent: 1 });
    expect(cuerpos()).toEqual(['Seguro vence en 3 días. Monto: USD 40.00']);
  });

  it('un recibo de cada varios meses, en un mes que no le toca, no se avisa ni forzando', async () => {
    filas = [recibo({ frequency: 'semiannual', anchor_month: 6 })]; // junio y diciembre
    expect(await probarEl(2026, 11, 20)).toMatchObject({ sent: 0, skipped: 1 });
    expect(sendWebPush).not.toHaveBeenCalled();
  });

  it('la consulta trae la frecuencia del recibo: sin ella, todo parecería mensual', async () => {
    await probarEl(2026, 11, 20);
    const consulta = llamadas.find((l) => l.q.startsWith('SELECT mp.id'))?.q ?? '';
    expect(consulta).toContain('mp.frequency');
    expect(consulta).toContain('mp.anchor_month');
  });
});

/**
 * «Disparar recordatorios» fuerza todo lo pendiente, y avisaba también de lo
 * ya pagado: «Seguro vence HOY» de un recibo pagado hacía pensar que el pago
 * no había entrado. Y el pospuesto vencido insistía igual.
 */
describe('POST /api/notifications/trigger — no recuerda lo ya pagado', () => {
  const pagado = (month: number, year: number) => ({ payment_id: 'p1', month, year });
  const AGO_OCT = [pagado(8, 2026), pagado(9, 2026), pagado(10, 2026)];
  const limpiados = () =>
    llamadas.filter((l) => l.q.startsWith('UPDATE monthly_payments SET snoozed_until = NULL')).map((l) => l.v[0]);

  it('forzando, no avisa de un cobro ya pagado, y lo dice', async () => {
    pagos = [pagado(11, 2026)];
    expect(await probarEl(2026, 11, 30)).toMatchObject({
      sent: 0,
      skipped: 1,
      message: 'No hay pagos pendientes que avisar: lo que toca ya está pagado.',
    });
    expect(sendWebPush).not.toHaveBeenCalled();
  });

  it('sin forzar, tampoco dentro de la ventana', async () => {
    pagos = [pagado(11, 2026)];
    expect(await probarEl(2026, 11, 27, { forzar: false })).toMatchObject({
      sent: 0,
      message: 'Ningún pago está dentro de la ventana de notificación (ni hay pospuestos vencidos).',
    });
  });

  it('el pago del mes pasado no cuenta para este', async () => {
    pagos = [pagado(10, 2026)];
    expect(await probarEl(2026, 11, 30)).toMatchObject({ sent: 1 });
  });

  it('un pospuesto vencido de un recibo pagado se limpia sin insistir', async () => {
    filas = [recibo({ due_day: 15, snoozed_until: '2026-11-19T09:00:00.000Z' })];
    pagos = [...AGO_OCT, pagado(11, 2026)];
    expect(await probarEl(2026, 11, 20)).toMatchObject({ sent: 0, skipped: 1, expiredCleared: 1 });
    expect(sendWebPush).not.toHaveBeenCalled();
    expect(limpiados()).toEqual([['p1']]);
  });

  it('un pospuesto vencido sin pagar insiste, como siempre', async () => {
    filas = [recibo({ due_day: 15, snoozed_until: '2026-11-19T09:00:00.000Z' })];
    pagos = AGO_OCT;
    expect(await probarEl(2026, 11, 20)).toMatchObject({ sent: 1, expiredCleared: 1 });
    expect(cuerpos()).toEqual(['El recordatorio de "Seguro" que pospusiste ya venció. ¡No olvides pagarlo!']);
  });

  it('la consulta trae la fecha de alta, que hace falta para contar los atrasos', async () => {
    await probarEl(2026, 11, 20);
    const consulta = llamadas.find((l) => l.q.startsWith('SELECT mp.id'))?.q ?? '';
    expect(consulta).toContain('mp.created_at');
  });
});
