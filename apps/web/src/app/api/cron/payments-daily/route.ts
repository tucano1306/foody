import { NextRequest, NextResponse } from 'next/server';
import { rechazoCron } from '@/lib/cron-auth';
import { sql } from '@/lib/db';
import { ensureExpenseScopeSchema } from '@/lib/ensure-schema';
import { sendWebPush } from '@/lib/web-push';
import { claveDelCobro, decisionCron } from '@/lib/cron-pagos';
import { cobrosYaPagados } from '@/lib/cron-pagos-data';
import type { PushSubscription } from 'web-push';

export const runtime = 'nodejs';
export const maxDuration = 60;

type PaymentRow = {
  id: string;
  name: string;
  amount: string;
  currency: string;
  due_day: number;
  frequency: string | null;
  anchor_month: number | null;
  notification_days_before: number;
  snoozed_until: string | null;
  is_auto_pay: boolean;
  user_id: string;
  push_subscription: PushSubscription | null;
};

function buildBody(name: string, days: number, currency: string, amount: string): string {
  if (days === 0) return `¡${name} vence HOY! Monto: ${currency} ${amount}`;
  const plural = days > 1 ? 's' : '';
  return `${name} vence en ${days} día${plural}. Monto: ${currency} ${amount}`;
}

type Outcome = 'sent' | 'auto_paid' | 'skipped' | 'gone' | 'fail';

async function processRow(row: PaymentRow, now: Date, pagados: ReadonlySet<string>): Promise<Outcome> {
  // La frecuencia manda: un recibo semestral se cobra y se avisa solo en sus
  // dos meses del año, no cada mes en su día (ver lib/cron-pagos.ts).
  const decision = decisionCron(row, now);

  // Pago automático: el día de cobro —el 31 cae el 30 en noviembre y el 28 en
  // febrero, como en la pantalla— se registra como pagado y se avisa.
  if (row.is_auto_pay && decision.tocaCobrarHoy) {
    const month = now.getMonth() + 1;
    const year = now.getFullYear();
    const registrado = await sql`
      INSERT INTO payment_records (id, payment_id, month, year, paid_at, amount, status, user_id, created_at)
      VALUES (gen_random_uuid(), ${row.id}, ${month}, ${year}, NOW(), ${row.amount}, 'paid', ${row.user_id}, NOW())
      ON CONFLICT (payment_id, month, year) DO NOTHING
      RETURNING id
    `;
    // Si el mes ya tenía su registro (lo marcó a mano antes de su día), el
    // cron no ha hecho nada: «marcado automáticamente hoy» sería falso. Y
    // tampoco hace falta recordatorio, porque ya está pagado.
    if (registrado.length === 0) return 'skipped';
    if (row.push_subscription) {
      await sendWebPush(row.push_subscription, {
        title: '✅ Pago automático registrado',
        body: `${row.name} (${row.currency} ${row.amount}) fue marcado como pagado automáticamente hoy.`,
        url: `/payments?payment=${row.id}`,
        data: { type: 'auto_paid', paymentId: row.id },
      });
    }
    return 'auto_paid';
  }

  if (row.snoozed_until && new Date(row.snoozed_until) > now) return 'skipped';
  const days = decision.dias;
  if (!decision.vencimientoReal) return 'skipped';
  if (days > row.notification_days_before || days < 0) return 'skipped';
  // Ese cobro ya tiene su pago (a mano antes de su día, o por adelantado en un
  // recibo de cada varios meses): «vence en N días» sería falso. El aviso solo
  // miraba la fecha y lo mandaba igual.
  if (pagados.has(claveDelCobro(row.id, decision.cobro))) return 'skipped';
  if (!row.push_subscription) return 'skipped';

  const result = await sendWebPush(row.push_subscription, {
    title: '💳 Foody — Recordatorio de pago',
    body: buildBody(row.name, days, row.currency, row.amount),
    url: `/payments?payment=${row.id}`,
    data: { type: 'payment_reminder', paymentId: row.id, daysUntilDue: days },
  });
  if (result.ok) return 'sent';
  if (result.gone) return 'gone';
  return 'fail';
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const rechazo = rechazoCron(request);
  if (rechazo) return rechazo;

  const now = new Date();

  // Un recibo en pausa ni avisa ni se registra solo como pagado: no se cobra
  // mientras esté parado (lib/pausa-pagos.ts). La columna puede no existir
  // todavía si el cron es lo primero que corre tras desplegar.
  await ensureExpenseScopeSchema();
  const rows = await sql`
    SELECT mp.id, mp.name, mp.amount, mp.currency, mp.due_day,
           mp.frequency, mp.anchor_month,
           mp.notification_days_before, mp.snoozed_until,
           mp.is_auto_pay, mp.user_id, u.push_subscription
    FROM monthly_payments mp
    JOIN users u ON u.id = mp.user_id
    WHERE mp.is_active = true AND mp.paused_at IS NULL
  ` as PaymentRow[];
  const pagados = await cobrosYaPagados(rows.map((r) => r.id), now);

  let sent = 0;
  let skipped = 0;
  let autoPaid = 0;
  const goneUserIds: string[] = [];

  for (const row of rows) {
    const outcome = await processRow(row, now, pagados);
    if (outcome === 'sent') sent++;
    else if (outcome === 'auto_paid') autoPaid++;
    else if (outcome === 'gone') goneUserIds.push(row.user_id);
    else if (outcome === 'skipped') skipped++;
  }

  if (goneUserIds.length) {
    await sql`UPDATE users SET push_subscription = NULL WHERE id = ANY(${goneUserIds}::uuid[])`;
  }

  return NextResponse.json({ checked: rows.length, sent, skipped, autoPaid });
}
