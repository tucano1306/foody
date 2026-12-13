/**
 * importe-del-mes.ts — lo que un recibo cuenta en los totales de ESTE mes.
 *
 * La pantalla de Pagos sumaba el importe de cada recibo en el total del mes,
 * fuera cual fuera su frecuencia. Y como un recibo que no vence este mes se da
 * por «al día» (no hay nada que pagar), un seguro de $480 cada seis meses
 * aparecía cada mes como «pagado» y sumaba sus $480 a «Pagos de noviembre»,
 * «de diciembre»… El Plan financiero no tenía el problema: allí cuenta lo que
 * cuesta AL MES ($80.00), que es otra pregunta.
 *
 * Esta pantalla responde «¿qué sale de la cuenta este mes?»:
 * - pagado este mes → lo que de verdad se cobró (el registro manda: si se
 *   cobraron $83.40, no son los $480 de la ficha);
 * - vence este mes y no se ha pagado → su importe;
 * - no vence este mes → nada.
 *
 * Módulo PURO: sin React y sin SQL. Se prueba en importe-del-mes.test.ts.
 */

import { isDueInMonth, normalizeFrequency } from './payment-frequency';
import { finDelCobro } from './payment-aggregates';
import { cobroEnPausa, pausasDe, type PausaGuardada } from './pausa-pagos';

export interface ReciboDelMes {
  readonly amount: number;
  readonly frequency?: unknown;
  readonly anchorMonth?: number | null;
  /** Con el día de cobro y las pausas se sabe si el cobro de este mes cayó en una. */
  readonly dueDay?: number;
  readonly pausedAt?: string | null;
  readonly pausas?: readonly PausaGuardada[] | null;
  readonly currentRecord?: {
    readonly status: string;
    readonly amount: number;
    readonly actualAmount: number | null;
  } | null;
}

/**
 * ¿Es un pago mensual? Los de cada 2, 3, 6 o 12 meses NO entran en los pagos
 * mensuales: se ven aparte y en la agenda un mes antes de vencer. Es lo que
 * pidió el dueño: un seguro de $480 cada seis meses no es un gasto mensual,
 * y sumarlo al mes en que toca hacía saltar ese mes $480 sin avisar.
 */
export function esMensual(r: { readonly frequency?: unknown }): boolean {
  return normalizeFrequency(r.frequency) === 'monthly';
}

function pagadoEsteMes(r: ReciboDelMes): boolean {
  return r.currentRecord?.status === 'paid';
}

/**
 * ¿Le toca a este recibo este mes? Sí si vence este mes, y también si se
 * registró un pago este mes aunque no tocara: ese dinero salió de verdad.
 *
 * No le toca si su cobro de este mes cayó en una pausa. Pasa al reanudar
 * después del día de cobro: ese mes no se cobró, y la tarjeta lo daba por
 * «Pagado este mes» con su importe sumado a lo pagado.
 */
export function tocaEsteMes(r: ReciboDelMes, ahora: Date): boolean {
  if (pagadoEsteMes(r)) return true;
  const mes = ahora.getMonth() + 1;
  if (!isDueInMonth(normalizeFrequency(r.frequency), r.anchorMonth ?? null, mes)) return false;
  if (r.dueDay === undefined) return true;
  return !cobroEnPausa(finDelCobro(ahora.getFullYear(), mes, r.dueDay), pausasDe(r));
}

export function importeDelMes(r: ReciboDelMes, ahora: Date): number {
  if (pagadoEsteMes(r)) return r.currentRecord!.actualAmount ?? r.currentRecord!.amount;
  return tocaEsteMes(r, ahora) ? r.amount : 0;
}
