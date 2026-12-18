import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@/lib/db';
import { getRouteUser, notFound, unauthorized } from '@/lib/route-helpers';
import { listUnpaidMonths, mesDelCiclo, mesQueSalda, monthKey } from '@/lib/payment-aggregates';
import { estaPausado, pausadoDesde, pausasDeFila } from '@/lib/pausa-pagos';
import { normalizeAnchorMonth, normalizeFrequency } from '@/lib/payment-frequency';
import { sendWebPush } from '@/lib/web-push';
import type { PushSubscription } from 'web-push';
import { programarSyncComputo } from '@/lib/computo/programar';

const ALLOWED_METHODS = new Set(['transfer', 'debit_card', 'credit_card', 'cash', 'bank_account', 'other']);

function parseAmount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string') {
    const n = Number.parseFloat(value);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

function parseString(value: unknown, max = 100): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();
  // Lleva el cambio a Computo después de responder (solo el dueño; ver lib/computo).
  programarSyncComputo(user.userId);

  const { id } = await params;
  const now = new Date();

  const [paymentRows, allRecords] = await Promise.all([
    sql`SELECT * FROM monthly_payments WHERE id = ${id} AND user_id = ${user.userId} LIMIT 1`,
    sql`SELECT month, year FROM payment_records WHERE payment_id = ${id} AND user_id = ${user.userId} AND status = 'paid'`,
  ]);
  if (!paymentRows.length) return notFound();

  let body: Record<string, unknown> = {};
  try { body = await request.json() as Record<string, unknown>; } catch { body = {}; }

  const payment = paymentRows[0];
  const defaultAmount = Number.parseFloat(String(payment.amount));
  const actual = parseAmount(body.amount);
  const finalAmount = actual ?? defaultAmount;

  const rawMethod = parseString(body.paymentMethod, 20);
  const method = rawMethod && ALLOWED_METHODS.has(rawMethod) ? rawMethod : null;
  const bankAccount = parseString(body.bankAccount, 100);
  const notes = parseString(body.notes, 500);

  // El mes que salda: el atraso más antiguo, contado con la frecuencia del
  // recibo como en la pantalla; sin atrasos, el mes del ciclo en curso.
  const paidKeys = new Set(allRecords.map((r) => monthKey(Number(r.year), Number(r.month))));
  const frecuencia = normalizeFrequency(payment.frequency);
  const ancla = normalizeAnchorMonth(payment.anchor_month, frecuencia);
  const pausas = pausasDeFila(payment);
  const createdAt = new Date(payment.created_at as string);
  const dueDay = Number(payment.due_day);

  // En pausa no hay cobro que pagar: el mes del ciclo cae en la pausa, y su
  // registro sería un pago de algo que no se cobra. Lo atrasado de antes de
  // pausar sí se puede pagar: es dinero que se debe (lib/pausa-pagos.ts).
  if (
    estaPausado({ pausedAt: pausadoDesde(payment.paused_at) }) &&
    listUnpaidMonths(createdAt, dueDay, paidKeys, now, frecuencia, ancla, pausas).length === 0
  ) {
    return NextResponse.json({ message: 'Este pago está en pausa. Reanúdalo para pagarlo.' }, { status: 409 });
  }

  const { month, year } = mesQueSalda({
    createdAt,
    dueDay,
    paidKeys,
    now,
    frequency: frecuencia,
    anchorMonth: ancla,
    pausas,
  });

  const rows = await sql`
    INSERT INTO payment_records (
      id, payment_id, month, year, paid_at,
      amount, actual_amount, payment_method, bank_account, notes,
      status, user_id, created_at
    )
    VALUES (
      gen_random_uuid(), ${id}, ${month}, ${year}, NOW(),
      ${finalAmount}, ${actual}, ${method}, ${bankAccount}, ${notes},
      'paid', ${user.userId}, NOW()
    )
    ON CONFLICT (payment_id, month, year)
    DO UPDATE SET
      status = 'paid',
      paid_at = NOW(),
      amount = EXCLUDED.amount,
      actual_amount = EXCLUDED.actual_amount,
      payment_method = EXCLUDED.payment_method,
      bank_account = EXCLUDED.bank_account,
      notes = EXCLUDED.notes
    RETURNING *
  `;

  // Push notification: payment marked as paid
  const subRows = await sql`SELECT push_subscription FROM users WHERE id = ${user.userId} LIMIT 1`;
  const sub = subRows[0]?.push_subscription as PushSubscription | null | undefined;
  if (sub?.endpoint) {
    const name = String(payment.name ?? '');
    const currency = String(payment.currency ?? 'USD');
    const displayAmount = finalAmount.toFixed(2);
    await sendWebPush(sub, {
      title: '✅ Pago registrado',
      body: `${name} (${currency} ${displayAmount}) marcado como pagado.`,
      url: `/payments?payment=${id}`,
      data: { type: 'payment_paid', paymentId: id },
    });
  }

  return NextResponse.json({ ...rows[0], targetMonth: month, targetYear: year, paidAmount: finalAmount });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();
  // Lleva el cambio a Computo después de responder (solo el dueño; ver lib/computo).
  programarSyncComputo(user.userId);

  const { id } = await params;
  const paymentRows = await sql`
    SELECT frequency, anchor_month FROM monthly_payments WHERE id = ${id} AND user_id = ${user.userId} LIMIT 1
  `;
  if (!paymentRows.length) return notFound();

  // Desmarcar quita lo que la hoja enseña como pagado, y en este orden:
  // - El pago de este mes, si lo hay. En un mensual, o en el mes de cobro de
  //   uno que no lo es, es lo de siempre. Fuera de su mes también puede
  //   haberlo: antes «Pagado» lo apuntaba en el mes en curso fuera cual fuera,
  //   y la hoja lo da por «Pagado este mes» (tocaEsteMes). Si se quitaba otro,
  //   el botón no hacía nada.
  // - Si no, el del próximo cobro pagado por adelantado (mesDelCiclo), que es
  //   donde «Pagado» lo apunta ahora fuera de su mes.
  const ahora = new Date();
  const esteMes = { month: ahora.getMonth() + 1, year: ahora.getFullYear() };
  const frecuencia = normalizeFrequency(paymentRows[0].frequency);
  const ciclo = mesDelCiclo(ahora, frecuencia, normalizeAnchorMonth(paymentRows[0].anchor_month, frecuencia));
  const quitar = ({ month, year }: { month: number; year: number }) => sql`
    DELETE FROM payment_records
    WHERE payment_id = ${id} AND user_id = ${user.userId} AND month = ${month} AND year = ${year}
    RETURNING amount, actual_amount
  `;
  let removed = await quitar(esteMes);
  if (!removed.length && monthKey(ciclo.year, ciclo.month) !== monthKey(esteMes.year, esteMes.month)) {
    removed = await quitar(ciclo);
  }
  const rec = removed[0] as { amount: unknown; actual_amount: unknown } | undefined;
  const amount = rec
    ? Number.parseFloat(String(rec.actual_amount ?? rec.amount)) || 0
    : 0;
  return NextResponse.json({ removed: removed.length > 0, amount });
}