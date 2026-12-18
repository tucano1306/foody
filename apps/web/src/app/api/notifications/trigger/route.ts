import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@/lib/db';
import { ensureExpenseScopeSchema } from '@/lib/ensure-schema';
import { sendWebPush } from '@/lib/web-push';
import { getRouteUser, unauthorized } from '@/lib/route-helpers';
import { claveDelCobro, decisionCron } from '@/lib/cron-pagos';
import { cobrosYaPagados, recibosPendientes } from '@/lib/cron-pagos-data';
import type { PushSubscription } from 'web-push';

export const runtime = 'nodejs';
export const maxDuration = 30;

type PaymentRow = {
  id: string;
  name: string;
  amount: string;
  currency: string;
  due_day: number;
  frequency: string | null;
  anchor_month: number | null;
  created_at: string | Date;
  pausas: unknown;
  notification_days_before: number;
  snoozed_until: string | null;
  push_subscription: PushSubscription | null;
};

/** Lo ya pagado, leído una vez para toda la ronda (lib/cron-pagos-data.ts). */
interface LoPagado {
  /** Cobros con su pago, en claves de `claveDelCobro`. */
  readonly cobros: ReadonlySet<string>;
  /** Recibos con pospuesto vencido a los que aún les queda algo por pagar. */
  readonly pendientes: ReadonlySet<string>;
}

function buildBody(name: string, days: number, currency: string, amount: string): string {
  if (days === 0) return `¡${name} vence HOY! Monto: ${currency} ${amount}`;
  const plural = days > 1 ? 's' : '';
  return `${name} vence en ${days} día${plural}. Monto: ${currency} ${amount}`;
}

/**
 * Al forzar no hay ventana que valga: si no salió nada es porque no queda nada
 * sin pagar, y decir «ningún pago está dentro de la ventana» confundía.
 */
function mensajeDeLaPrueba(sent: number, force: boolean): string {
  if (sent > 0) return `Se enviaron ${sent} notificación(es).`;
  if (force) return 'No hay pagos pendientes que avisar: lo que toca ya está pagado.';
  return 'Ningún pago está dentro de la ventana de notificación (ni hay pospuestos vencidos).';
}

type RowOutcome = 'sent' | 'sent_expired' | 'expired_paid' | 'skipped';

async function processRow(
  row: PaymentRow,
  subscription: PushSubscription,
  now: Date,
  force: boolean,
  pagado: LoPagado,
): Promise<RowOutcome> {
  const snoozeDate = row.snoozed_until ? new Date(row.snoozed_until) : null;
  const snoozeActive = snoozeDate !== null && snoozeDate > now;
  const snoozeExpired = snoozeDate !== null && snoozeDate <= now;
  // La misma cuenta que el cron diario (lib/cron-pagos.ts). Esta ruta llevaba
  // su propia copia: comparaba el día de cobro con el de hoy tal cual, y el 30
  // de noviembre decía «vence en 1 día» de un recibo del 31 que vence ese día.
  // Tampoco miraba la frecuencia del recibo.
  const decision = decisionCron(row, now);
  const days = decision.dias;

  // Expired snooze → "recordatorio vencido"
  if (snoozeExpired) {
    // Como el cron de pospuestos: si se pagó mientras tanto, se limpia sin
    // decir «¡No olvides pagarlo!».
    if (!pagado.pendientes.has(row.id)) return 'expired_paid';
    const r = await sendWebPush(subscription, {
      title: '💳 Pago pendiente',
      body: `El recordatorio de "${row.name}" que pospusiste ya venció. ¡No olvides pagarlo!`,
      url: `/payments?payment=${row.id}`,
    });
    return r.ok ? 'sent_expired' : 'skipped';
  }

  // Active snooze → skip always
  if (snoozeActive) return 'skipped';

  // Un recibo de cada varios meses, en un mes que no le toca, no tiene cobro
  // que avisar. Ni siquiera al forzar la prueba: anunciaría uno que no existe.
  if (!decision.vencimientoReal) return 'skipped';

  // Ese cobro ya está pagado: tampoco al forzar, que es «todo lo pendiente», y
  // un «vence en N días» de algo pagado haría pensar que el pago no entró.
  if (pagado.cobros.has(claveDelCobro(row.id, decision.cobro))) return 'skipped';

  // No snooze: send if force OR within notification window
  const withinWindow = days >= 0 && days <= row.notification_days_before;
  if (force || withinWindow) {
    const r = await sendWebPush(subscription, {
      title: '💳 Foody — Recordatorio de pago',
      body: buildBody(row.name, days, row.currency, row.amount),
      url: `/payments?payment=${row.id}`,
      data: { type: 'payment_reminder', paymentId: row.id, daysUntilDue: days },
    });
    return r.ok ? 'sent' : 'skipped';
  }

  return 'skipped';
}

/**
 * POST /api/notifications/trigger
 * Runs the same logic as the daily/reminder crons but only for the current
 * user, on-demand. Useful for testing without waiting for the 9 AM UTC cron.
 * ?force=true → send for ALL pending unpaid payments, bypassing the window.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();

  const force = request.nextUrl.searchParams.get('force') === 'true';
  const now = new Date();

  // Los recibos en pausa no avisan, igual que en el cron (lib/pausa-pagos.ts).
  await ensureExpenseScopeSchema();
  const rows = await sql`
    SELECT mp.id, mp.name, mp.amount, mp.currency, mp.due_day,
           mp.frequency, mp.anchor_month, mp.created_at, mp.pausas,
           mp.notification_days_before, mp.snoozed_until,
           u.push_subscription
    FROM monthly_payments mp
    JOIN users u ON u.id = mp.user_id
    WHERE mp.is_active = true AND mp.paused_at IS NULL AND mp.user_id = ${user.userId}
  ` as PaymentRow[];

  if (rows.length === 0) {
    return NextResponse.json({ ok: true, checked: 0, sent: 0, message: 'No tienes pagos activos.' });
  }

  const subscription = rows[0].push_subscription;
  if (!subscription) {
    return NextResponse.json(
      { ok: false, reason: 'no_subscription', message: 'No tienes notificaciones activadas en este dispositivo.' },
      { status: 400 },
    );
  }

  const vencidos = rows.filter((r) => r.snoozed_until !== null && new Date(r.snoozed_until) <= now);
  const [cobros, pendientes] = await Promise.all([
    cobrosYaPagados(rows.map((r) => r.id), now),
    recibosPendientes(vencidos, now),
  ]);

  let sent = 0;
  let skipped = 0;
  const expiredIds: string[] = [];

  for (const row of rows) {
    const outcome = await processRow(row, subscription, now, force, { cobros, pendientes });
    if (outcome === 'sent_expired') { sent++; expiredIds.push(row.id); }
    else if (outcome === 'sent') sent++;
    else if (outcome === 'expired_paid') { skipped++; expiredIds.push(row.id); }
    else skipped++;
  }

  if (expiredIds.length > 0) {
    await sql`
      UPDATE monthly_payments
      SET snoozed_until = NULL, updated_at = NOW()
      WHERE id = ANY(${expiredIds}::uuid[])
    `;
  }

  return NextResponse.json({
    ok: true,
    checked: rows.length,
    sent,
    skipped,
    expiredCleared: expiredIds.length,
    message: mensajeDeLaPrueba(sent, force),
  });
}
