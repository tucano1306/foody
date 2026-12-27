/**
 * Shared aggregate helpers for monthly payments.
 *
 * A month counts as "unpaid" once its due date passed without a paid record,
 * starting from the month the payment was created. The oldest unpaid month is
 * always settled first when the user marks the payment as paid, so the
 * accumulated debt drains month by month.
 *
 * Used by the API routes AND the server-side data layer (lib/api.ts) so both
 * return exactly the same numbers, and by client components for month labels.
 */

export interface UnpaidMonth {
  month: number; // 1-12
  year: number;
}

export interface PaidRecordInput {
  month: number;
  year: number;
  amount: number;
  actualAmount: number | null;
  paidAt: string | null; // ISO
}

export interface PaymentAggregates {
  isPaidThisMonth: boolean;
  /**
   * ¿Tiene ya su pago el mes del ciclo en curso (`mesDelCiclo`)? En un mes de
   * cobro es lo mismo que `isPaidThisMonth`. Fuera de su mes dice si el
   * próximo cobro está pagado por adelantado: sin esto, la hoja ofrecía
   * «Desmarcar» de un pago que no existía, y el botón no hacía nada.
   */
  cicloPagado: boolean;
  /** Months whose due date passed without payment — oldest first. */
  unpaidMonths: UnpaidMonth[];
  missedMonths: number;
  accumulatedDebt: number;
  /** All-time sum actually paid (Σ actualAmount ?? amount). */
  totalPaidAllTime: number;
  /** All-time count of paid records. */
  paidCountAllTime: number;
  /** ISO timestamp of the most recent paid record. */
  lastPaidAt: string | null;
}

export const EMPTY_AGGREGATES: PaymentAggregates = {
  isPaidThisMonth: false,
  cicloPagado: false,
  unpaidMonths: [],
  missedMonths: 0,
  accumulatedDebt: 0,
  totalPaidAllTime: 0,
  paidCountAllTime: 0,
  lastPaidAt: null,
};

export function monthKey(year: number, month: number): string {
  return `${year}-${month}`;
}

import { isDueInMonth, nextDueMonth, type PaymentFrequency } from './payment-frequency';
import { cobroEnPausa, type Pausa } from './pausa-pagos';

/** Safety cap when walking months (10 years). */
const MAX_MONTHS = 120;

/**
 * El final del día de cobro de un mes (1-12), llevado al largo de ese mes: un
 * recibo del 31 vence el 30 en noviembre. Es el instante en que el mes pasa a
 * estar atrasado, y el que se compara con las pausas.
 */
export function finDelCobro(year: number, month: number, dueDay: number): Date {
  const daysInMonth = new Date(year, month, 0).getDate();
  return new Date(year, month - 1, Math.min(dueDay, daysInMonth), 23, 59, 59, 999);
}

/**
 * Months (from the payment's creation month) whose due date already passed
 * without a paid record — oldest first. The current month is included once
 * its due day is over.
 */
export function listUnpaidMonths(
  createdAt: Date,
  dueDay: number,
  paidKeys: ReadonlySet<string>,
  now: Date = new Date(),
  frequency: PaymentFrequency = 'monthly',
  anchorMonth: number | null = null,
  pausas: readonly Pausa[] = [],
): UnpaidMonth[] {
  const out: UnpaidMonth[] = [];
  const cursor = new Date(createdAt.getFullYear(), createdAt.getMonth(), 1);
  for (let i = 0; i < MAX_MONTHS; i++) {
    const y = cursor.getFullYear();
    const m = cursor.getMonth() + 1;
    const due = finDelCobro(y, m, dueDay);
    if (due >= now) break;
    // Un mes en que NO toca cobrar no puede estar atrasado. Sin esto, un seguro
    // semestral acumulaba cinco atrasos falsos por cada cobro real, y el plan
    // los anunciaba como deuda vencida. Y un cobro que cayó en una pausa
    // tampoco: el recibo estaba parado (ver lib/pausa-pagos.ts).
    if (isDueInMonth(frequency, anchorMonth, m) && !paidKeys.has(monthKey(y, m)) && !cobroEnPausa(due, pausas)) {
      out.push({ month: m, year: y });
    }
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return out;
}

/**
 * El mes del ciclo en curso: este mes si en él toca cobrar; si no, el próximo
 * mes de cobro.
 *
 * Es el mes que salda un «Pagado» sin atrasos y el que deshace «Desmarcar».
 * Un recibo de cada varios meses no tiene nada que saldar en un mes que no le
 * toca: lo que se pague entonces es el próximo cobro, por adelantado. Si se
 * guardara en el mes en curso, quedaría en un mes que la pantalla no cuenta y
 * el mes de cobro volvería a pedir el pago.
 */
export function mesDelCiclo(
  now: Date,
  frequency: PaymentFrequency = 'monthly',
  anchorMonth: number | null = null,
): UnpaidMonth {
  const { monthsAhead } = nextDueMonth(frequency, anchorMonth, now.getMonth() + 1);
  const mes = new Date(now.getFullYear(), now.getMonth() + monthsAhead, 1);
  return { month: mes.getMonth() + 1, year: mes.getFullYear() };
}

/**
 * El mes que salda un «Pagado»: el atraso más antiguo y, sin atrasos, el mes
 * del ciclo en curso.
 *
 * Los atrasos se cuentan con la frecuencia del recibo, igual que en la
 * pantalla (`buildPaymentAggregates`). La ruta los contaba como si todo fuera
 * mensual: un semestral pagado en su mes iba a parar al mes más antiguo «sin
 * pagar» de los que no le tocan, y su mes de cobro seguía pendiente.
 */
export function mesQueSalda(params: {
  createdAt: Date;
  dueDay: number;
  paidKeys: ReadonlySet<string>;
  now?: Date;
  frequency?: PaymentFrequency;
  anchorMonth?: number | null;
  pausas?: readonly Pausa[];
}): UnpaidMonth {
  const now = params.now ?? new Date();
  const frequency = params.frequency ?? 'monthly';
  const anchorMonth = params.anchorMonth ?? null;
  const atrasados = listUnpaidMonths(params.createdAt, params.dueDay, params.paidKeys, now, frequency, anchorMonth, params.pausas);
  return atrasados[0] ?? mesDelCiclo(now, frequency, anchorMonth);
}

/**
 * El próximo cobro que falta por pagar y aún no ha vencido, YYYY-MM-DD.
 *
 * Los vencidos sin pagar no salen aquí: son los atrasos (`listUnpaidMonths`), y
 * el corte es el mismo instante, así que un cobro está en un sitio o en el
 * otro, nunca en los dos.
 */
export function proximoCobro(params: {
  dueDay: number;
  frequency: PaymentFrequency;
  anchorMonth: number | null;
  paidRecords: readonly Pick<PaidRecordInput, 'month' | 'year'>[];
  now?: Date;
}): string | null {
  const now = params.now ?? new Date();
  const paidKeys = new Set(params.paidRecords.map((r) => monthKey(r.year, r.month)));
  // Dos años: un anual pagado por adelantado sigue teniendo su próximo cobro.
  for (let i = 0; i < 25; i++) {
    const cursor = new Date(now.getFullYear(), now.getMonth() + i, 1);
    const y = cursor.getFullYear();
    const m = cursor.getMonth() + 1;
    const due = finDelCobro(y, m, params.dueDay);
    if (due < now || paidKeys.has(monthKey(y, m)) || !isDueInMonth(params.frequency, params.anchorMonth, m)) continue;
    return `${y}-${String(m).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
  }
  return null;
}

export function buildPaymentAggregates(params: {
  createdAt: Date;
  dueDay: number;
  amount: number;
  paidRecords: readonly PaidRecordInput[];
  now?: Date;
  frequency?: PaymentFrequency;
  anchorMonth?: number | null;
  /** Las pausas del recibo (lib/pausa-pagos.ts): sus cobros no se deben. */
  pausas?: readonly Pausa[];
}): PaymentAggregates {
  const now = params.now ?? new Date();
  const frequency = params.frequency ?? 'monthly';
  const anchorMonth = params.anchorMonth ?? null;
  const pausas = params.pausas ?? [];
  const paidKeys = new Set(params.paidRecords.map((r) => monthKey(r.year, r.month)));
  const unpaidMonths = listUnpaidMonths(params.createdAt, params.dueDay, paidKeys, now, frequency, anchorMonth, pausas);
  let totalPaidAllTime = 0;
  let lastPaidAt: string | null = null;
  for (const rec of params.paidRecords) {
    totalPaidAllTime += rec.actualAmount ?? rec.amount;
    if (rec.paidAt && (!lastPaidAt || rec.paidAt > lastPaidAt)) lastPaidAt = rec.paidAt;
  }
  const ciclo = mesDelCiclo(now, frequency, anchorMonth);
  return {
    // Un mes en que no toca pagar cuenta como «al día»: no hay nada pendiente
    // que hacer, y marcarlo como impagado llenaba la pantalla de rojo. Igual
    // un mes cuyo cobro cayó en una pausa: ese mes no se cobra.
    isPaidThisMonth:
      !isDueInMonth(frequency, anchorMonth, now.getMonth() + 1) ||
      cobroEnPausa(finDelCobro(now.getFullYear(), now.getMonth() + 1, params.dueDay), pausas) ||
      paidKeys.has(monthKey(now.getFullYear(), now.getMonth() + 1)),
    cicloPagado: paidKeys.has(monthKey(ciclo.year, ciclo.month)),
    unpaidMonths,
    missedMonths: unpaidMonths.length,
    accumulatedDebt: unpaidMonths.length * params.amount,
    totalPaidAllTime,
    paidCountAllTime: params.paidRecords.length,
    lastPaidAt,
  };
}

// ─── Month labels (es) ────────────────────────────────────────────────────────

export const SHORT_MONTHS_ES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'] as const;

export const LONG_MONTHS_ES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
] as const;

/** "may" for the current year, "may 25" for other years. */
export function formatMonthShort(entry: UnpaidMonth, now: Date = new Date()): string {
  const name = SHORT_MONTHS_ES[entry.month - 1] ?? String(entry.month);
  return entry.year === now.getFullYear() ? name : `${name} ${String(entry.year).slice(-2)}`;
}

/** "Mayo 2026" */
export function formatMonthLong(month: number, year: number): string {
  return `${LONG_MONTHS_ES[month - 1] ?? month} ${year}`;
}
