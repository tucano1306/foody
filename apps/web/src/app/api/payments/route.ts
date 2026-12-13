import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@/lib/db';
import { getRouteUser, unauthorized } from '@/lib/route-helpers';
import { normalizePaymentMethod, toLast4 } from '@/lib/payment-methods';
import { normalizeShare } from '@/lib/expense-scope';
import { ensureExpenseScopeSchema } from '@/lib/ensure-schema';
import { daysUntilNextDue, nextDueDate } from '@/lib/payment-cycle';
import { buildPaymentAggregates, EMPTY_AGGREGATES, type PaidRecordInput, type PaymentAggregates } from '@/lib/payment-aggregates';
import { randomUUID } from 'node:crypto';
import { normalizeAnchorMonth, normalizeFrequency } from '@/lib/payment-frequency';
import { pausadoDesde, pausasDeFila, pausasGuardadas } from '@/lib/pausa-pagos';

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value);
    return Number.isNaN(parsed) ? fallback : parsed;
  }
  return fallback;
}

function asInteger(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return Math.trunc(value);
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 10);
    return Number.isNaN(parsed) ? fallback : parsed;
  }
  return fallback;
}

function asText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function toISOStringSafe(value: unknown): string {
  if (!value) return new Date().toISOString();
  if (value instanceof Date) return value.toISOString();
  const d = new Date(value as string);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function mapPayment(
  row: Record<string, unknown>,
  aggregates: PaymentAggregates = EMPTY_AGGREGATES,
) {
  const dueDay = asInteger(row.due_day, 1);
  const frequency = normalizeFrequency(row.frequency);
  const anchorMonth = normalizeAnchorMonth(row.anchor_month, frequency);
  const amount = asNumber(row.amount);
  const isPaidThisMonth = aggregates.isPaidThisMonth;
  return {
    id: String(row.id),
    name: asText(row.name),
    description: (row.description as string | null | undefined) ?? null,
    amount,
    currency: asText(row.currency, 'USD'),
    dueDay,
    frequency,
    anchorMonth,
    category: asText(row.category, 'other'),
    isActive: row.is_active == null ? true : Boolean(row.is_active),
    notificationDaysBefore: asInteger(row.notification_days_before, 3),
    isVariableAmount: Boolean(row.is_variable_amount),
    isAutoPay: Boolean(row.is_auto_pay),
    businessShare: normalizeShare(row.business_share),
    paymentMethod: (row.payment_method as string | null | undefined) ?? null,
    bankName: (row.bank_name as string | null | undefined) ?? null,
    accountLast4: (row.account_last4 as string | null | undefined) ?? null,
    userId: String(row.user_id),
    createdAt: toISOStringSafe(row.created_at),
    updatedAt: toISOStringSafe(row.updated_at),
    isPaidThisMonth,
    cicloPagado: aggregates.cicloPagado,
    // Cycle-aware: once paid this month, the countdown restarts toward next month's due day.
    daysUntilDue: daysUntilNextDue(dueDay, isPaidThisMonth, new Date(), frequency, anchorMonth, aggregates.cicloPagado),
    nextDueDate: nextDueDate(dueDay, isPaidThisMonth, new Date(), frequency, anchorMonth, aggregates.cicloPagado).toISOString(),
    snoozedUntil: row.snoozed_until == null ? null : new Date(row.snoozed_until as string).toISOString(),
    pausedAt: pausadoDesde(row.paused_at),
    pausas: pausasGuardadas(row.pausas),
    missedMonths: aggregates.missedMonths,
    accumulatedDebt: aggregates.accumulatedDebt,
    unpaidMonths: aggregates.unpaidMonths,
    totalPaidAllTime: aggregates.totalPaidAllTime,
    paidCountAllTime: aggregates.paidCountAllTime,
    lastPaidAt: aggregates.lastPaidAt,
  };
}

export async function GET(request: NextRequest) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();

  await ensureExpenseScopeSchema();
  const [rows, allRecords] = await Promise.all([
    sql`SELECT * FROM monthly_payments WHERE user_id = ${user.userId} AND is_active = true ORDER BY due_day ASC`,
    // All paid records for this user: accumulated debt + all-time totals
    sql`SELECT payment_id, month, year, amount, actual_amount, paid_at FROM payment_records WHERE user_id = ${user.userId} AND status = 'paid'`,
  ]);

  const paidByPayment = new Map<string, PaidRecordInput[]>();
  for (const rec of allRecords) {
    const pid = String(rec.payment_id);
    const list = paidByPayment.get(pid) ?? [];
    list.push({
      month: asInteger(rec.month),
      year: asInteger(rec.year),
      amount: asNumber(rec.amount),
      actualAmount: rec.actual_amount == null ? null : asNumber(rec.actual_amount),
      paidAt: rec.paid_at == null ? null : toISOStringSafe(rec.paid_at),
    });
    paidByPayment.set(pid, list);
  }

  return NextResponse.json(
    rows.map((row) => {
      const pid = String(row.id);
      // Con la frecuencia, como la pantalla (lib/api.ts): sin ella, un
      // semestral salía con un atraso por cada mes que no le toca.
      const frecuencia = normalizeFrequency(row.frequency);
      const aggregates = buildPaymentAggregates({
        createdAt: new Date(row.created_at as string),
        dueDay: asInteger(row.due_day, 1),
        amount: asNumber(row.amount),
        paidRecords: paidByPayment.get(pid) ?? [],
        frequency: frecuencia,
        anchorMonth: normalizeAnchorMonth(row.anchor_month, frecuencia),
        pausas: pausasDeFila(row),
      });
      return mapPayment(row as Record<string, unknown>, aggregates);
    }),
  );
}

function parseAmount(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Number.parseFloat(value);
  return Number.NaN;
}

function validatePaymentBody(body: Record<string, unknown>): { name: string; amount: number; dueDay: number; notifyDays: number } | { error: string; status: number } {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) return { error: 'name is required', status: 422 };
  if (name.length > 255) return { error: 'name must be 255 characters or fewer', status: 422 };

  const amount = parseAmount(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'amount must be a positive number', status: 422 };

  const dueDay = typeof body.dueDay === 'number' ? Math.trunc(body.dueDay) : 1;
  if (dueDay < 1 || dueDay > 31) return { error: 'dueDay must be between 1 and 31', status: 422 };

  const rawNotify = typeof body.notificationDaysBefore === 'number' ? Math.trunc(body.notificationDaysBefore) : 3;
  const notifyDays = Number.isFinite(rawNotify) && rawNotify >= 0 ? rawNotify : 3;

  return { name, amount, dueDay, notifyDays };
}

export async function POST(request: NextRequest) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();

  let body: Record<string, unknown>;
  try {
    body = await request.json() as Record<string, unknown>;
  } catch {
    return NextResponse.json({ message: 'Invalid JSON body' }, { status: 400 });
  }

  const validated = validatePaymentBody(body);
  if ('error' in validated) {
    return NextResponse.json({ message: validated.error }, { status: validated.status });
  }
  const { name, amount, dueDay, notifyDays } = validated;

  const paymentMethod = normalizePaymentMethod(body.paymentMethod);
  const bankName =
    typeof body.bankName === 'string' && body.bankName.trim() ? body.bankName.trim().slice(0, 100) : null;
  const accountLast4 =
    typeof body.accountLast4 === 'string' && toLast4(body.accountLast4) ? toLast4(body.accountLast4) : null;

  // Cada cuanto vence. Por defecto mensual, que es lo que era todo hasta ahora.
  const frequency = normalizeFrequency(body.frequency);

  try {
    await ensureExpenseScopeSchema();
    const id = randomUUID();
    const rows = await sql`
      INSERT INTO monthly_payments (id, name, description, amount, currency, due_day, frequency, anchor_month, category, is_active, notification_days_before, is_variable_amount, is_auto_pay, business_share, payment_method, bank_name, account_last4, user_id, created_at, updated_at)
      VALUES (
        ${id},
        ${name},
        ${typeof body.description === 'string' ? body.description.slice(0, 1000) : null},
        ${amount},
        ${typeof body.currency === 'string' ? body.currency : 'USD'},
        ${dueDay},
        ${frequency},
        ${normalizeAnchorMonth(body.anchorMonth, frequency)},
        ${typeof body.category === 'string' ? body.category : null},
        true,
        ${notifyDays},
        ${Boolean(body.isVariableAmount)},
        ${Boolean(body.isAutoPay)},
        ${normalizeShare(body.businessShare)},
        ${paymentMethod},
        ${bankName},
        ${accountLast4},
        ${user.userId},
        NOW(), NOW()
      ) RETURNING *
    `;
    return NextResponse.json(mapPayment(rows[0] as Record<string, unknown>), { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Database error';
    return NextResponse.json({ message }, { status: 500 });
  }
}
