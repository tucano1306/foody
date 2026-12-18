import { NextRequest, NextResponse } from 'next/server';
import { rechazoCron } from '@/lib/cron-auth';
import { sql } from '@/lib/db';
import { ensureExpenseScopeSchema } from '@/lib/ensure-schema';
import { recibosPendientes } from '@/lib/cron-pagos-data';
import { sendWebPush } from '@/lib/web-push';
import type { PushSubscription } from 'web-push';

export const runtime = 'nodejs';
export const maxDuration = 30;

type PaymentRow = {
  id: string;
  name: string;
  user_id: string;
  created_at: string | Date;
  due_day: number;
  frequency: string | null;
  anchor_month: number | null;
  pausas: unknown;
  push_subscription: PushSubscription | null;
};

// GET /api/cron/payments-reminder — called by Vercel Cron
export async function GET(request: NextRequest): Promise<NextResponse> {
  const rechazo = rechazoCron(request);
  if (rechazo) return rechazo;

  // Pausar borra el «posponer», pero un recibo en pausa tampoco se recuerda
  // aunque le quede uno: está parado (lib/pausa-pagos.ts). `pausas` son las ya
  // terminadas, para no contar sus meses como pendientes.
  await ensureExpenseScopeSchema();
  const expired = await sql`
    SELECT mp.id, mp.name, mp.user_id, mp.created_at, mp.due_day,
           mp.frequency, mp.anchor_month, mp.pausas, u.push_subscription
    FROM monthly_payments mp
    JOIN users u ON u.id = mp.user_id
    WHERE mp.snoozed_until IS NOT NULL
      AND mp.snoozed_until <= NOW()
      AND mp.is_active = true
      AND mp.paused_at IS NULL
  ` as PaymentRow[];

  if (!expired.length) {
    return NextResponse.json({ notified: 0, cleared: 0 });
  }

  // Pagar no quita el «posponer», así que al vencer este aviso decía «¡No
  // olvides pagarlo!» de recibos pagados mientras tanto. Solo se insiste con
  // los que la tarjeta sigue dando por pendientes.
  const pendientes = await recibosPendientes(expired, new Date());

  let notified = 0;
  const ids = expired.map((r) => r.id);
  const goneUserIds: string[] = [];

  for (const row of expired) {
    if (!row.push_subscription || !pendientes.has(row.id)) continue;
    const result = await sendWebPush(row.push_subscription, {
      title: '💳 Pago pendiente',
      body: `El recordatorio de "${row.name}" que pospusiste ya venció. ¡No olvides pagarlo!`,
      url: `/payments?payment=${row.id}`,
    });
    if (result.ok) notified++;
    else if (result.gone) goneUserIds.push(row.user_id);
  }

  if (goneUserIds.length) {
    await sql`UPDATE users SET push_subscription = NULL WHERE id = ANY(${goneUserIds}::uuid[])`;
  }

  // Todos los vencidos se limpian, pagados o no: el «posponer» ya cumplió.
  await sql`
    UPDATE monthly_payments
    SET snoozed_until = NULL, updated_at = NOW()
    WHERE id = ANY(${ids}::uuid[])
  `;

  return NextResponse.json({ notified, cleared: ids.length });
}
