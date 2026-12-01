/**
 * Shared helpers for the monthly-payment cycle.
 *
 * A payment is a recurring bill due on a fixed day of the month (`dueDay`).
 * Once the current month's cycle is paid, the countdown "restarts" toward the
 * SAME day next month — that is the behaviour these helpers encode so the UI
 * and the API agree on a single source of truth.
 */

import { isDueInMonth, nextDueOn, type PaymentFrequency } from './payment-frequency';

const MS_PER_DAY = 86_400_000;

/**
 * Day-of-month due date for a given month, clamped to that month's length.
 *
 * Se exporta para el cron de pagos (lib/cron-pagos.ts): la pantalla y el cron
 * tienen que estar de acuerdo en que un recibo del 31 vence el 30 en
 * noviembre. Cuando el cron hacía su propia cuenta, la pantalla daba
 * noviembre por vencido y el cron no registraba nunca ese pago automático.
 */
export function dueDateFor(year: number, monthIndex: number, dueDay: number): Date {
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  return new Date(year, monthIndex, Math.min(dueDay, daysInMonth));
}

/** Midnight (local) of the given date — strips the time component. */
function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * The next date this bill must be paid.
 *
 * - If the current cycle is already paid → rolls forward to next month's due day
 *   (the countdown "restarts").
 * - Otherwise → this month's due day (which may already be in the past, i.e. overdue).
 *
 * `proximoCobroPagado` (el `cicloPagado` de los agregados): en un mes que no
 * le toca, el próximo cobro de un recibo de cada varios meses ya está pagado
 * por adelantado, así que lo que viene es el cobro siguiente.
 */
export function nextDueDate(
  dueDay: number,
  isPaidThisCycle: boolean,
  now: Date = new Date(),
  frequency: PaymentFrequency = 'monthly',
  anchorMonth: number | null = null,
  proximoCobroPagado = false,
): Date {
  const year = now.getFullYear();
  const month = now.getMonth();

  // Un recibo que no es mensual no salta al mes siguiente: salta al siguiente
  // mes de COBRO. Sin esto, un seguro semestral pagado en abril anunciaba su
  // proximo cargo para mayo.
  if (frequency !== 'monthly') {
    // Ya cobrado este ciclo: se busca desde el mes siguiente para no volver a
    // proponer el cobro que se acaba de pagar.
    const desde = isPaidThisCycle ? new Date(year, month + 1, 1) : now;
    const proximo = nextDueOn(frequency, anchorMonth, dueDay, desde);
    // Fuera de su mes, «Pagado» salda el próximo cobro por adelantado. Sin
    // saltarlo, la tarjeta seguía diciendo «Vence el 12 abr» (y pidiendo
    // apartar para él) con abril ya pagado. En su mes no hay nada que
    // saltar: el ciclo es este mes, y eso ya lo dice `isPaidThisCycle`.
    if (proximoCobroPagado && !isDueInMonth(frequency, anchorMonth, month + 1)) {
      return nextDueOn(frequency, anchorMonth, dueDay, new Date(proximo.getFullYear(), proximo.getMonth() + 1, 1));
    }
    return proximo;
  }

  return isPaidThisCycle
    ? dueDateFor(year, month + 1, dueDay)
    : dueDateFor(year, month, dueDay);
}

/**
 * Whole days from today until the next due date.
 *
 * - Paid cycle → positive number of days until next month's due day.
 * - Unpaid, upcoming → days remaining (0 = due today).
 * - Unpaid, overdue → negative (e.g. -2 = the due day passed 2 days ago).
 */
export function daysUntilNextDue(
  dueDay: number,
  isPaidThisCycle: boolean,
  now: Date = new Date(),
  frequency: PaymentFrequency = 'monthly',
  anchorMonth: number | null = null,
  proximoCobroPagado = false,
): number {
  const today = startOfDay(now);
  const due = nextDueDate(dueDay, isPaidThisCycle, now, frequency, anchorMonth, proximoCobroPagado);
  return Math.round((due.getTime() - today.getTime()) / MS_PER_DAY);
}
