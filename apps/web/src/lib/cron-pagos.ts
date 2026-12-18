/**
 * cron-pagos.ts — qué hace el cron diario con cada recibo, según su frecuencia.
 *
 * El cron de las 9:00 nació cuando todo era mensual: «si tiene pago automático
 * y hoy es su día, se registra como pagado; si vence pronto, se avisa». Cuando
 * llegaron los recibos cada 2, 3, 6 o 12 meses, el cron no se enteró: un
 * seguro semestral de $480 con pago automático se habría registrado como
 * pagado —y mandado a Computo como gasto— el día 14 de CADA mes, y su aviso
 * habría saltado todos los meses.
 *
 * Aquí se decide con el mismo `isDueInMonth` que usa el resto de la app.
 *
 * «Su día» es el día de cobro llevado al largo del mes, con el mismo
 * `dueDateFor` que usa la pantalla: un recibo del 31 vence el 30 en noviembre
 * y el 28 en febrero. El cron comparaba el 31 con el día de hoy tal cual, y
 * como noviembre no tiene día 31, nunca registraba ese pago automático: la
 * tarjeta daba el mes por vencido y lo enseñaba como acumulado aunque el banco
 * ya lo hubiera cobrado. Lo mismo le pasaba a los días 29 y 30 en febrero.
 *
 * Y antes de avisar se mira si ese cobro ya está pagado (`cobro`,
 * `quedaPorPagar`). Los avisos solo miraban fechas: un recibo pagado a mano
 * antes de su día recibía igual «vence en 2 días», y un «posponer» vencido
 * decía «¡No olvides pagarlo!» de algo ya pagado. Lo que se lee de la base
 * para saberlo está en cron-pagos-data.ts.
 *
 * Módulo PURO: sin SQL. Se prueba en cron-pagos.test.ts.
 */

import { buildPaymentAggregates } from './payment-aggregates';
import { dueDateFor } from './payment-cycle';
import { isDueInMonth, normalizeAnchorMonth, normalizeFrequency } from './payment-frequency';
import { pausasDeFila } from './pausa-pagos';

export interface ReciboParaCron {
  readonly due_day: number;
  readonly frequency?: unknown;
  readonly anchor_month?: unknown;
}

/** Lo que hace falta, además, para contar sus atrasos como la pantalla. */
export interface ReciboConHistoria extends ReciboParaCron {
  readonly created_at: string | Date;
  /** Las columnas de la pausa (lib/pausa-pagos.ts): sus cobros no se deben. */
  readonly paused_at?: unknown;
  readonly pausas?: unknown;
}

/** Un mes de cobro: el `month` (1-12) y `year` de su registro de pago. */
export interface MesDelCobro {
  readonly month: number;
  readonly year: number;
}

export interface DecisionCron {
  /** Hoy es el día de cobro de un mes en que toca: registrar el pago automático. */
  readonly tocaCobrarHoy: boolean;
  /** Días hasta el próximo día de cobro (este mes o el siguiente). */
  readonly dias: number;
  /** ¿Ese próximo día de cobro cae en un mes en que el recibo vence? */
  readonly vencimientoReal: boolean;
  /**
   * El mes de ese próximo cobro: el registro que lo da por pagado. Sin él, el
   * aviso no sabía si el cobro ya estaba pagado y avisaba igual.
   */
  readonly cobro: MesDelCobro;
}

export function decisionCron(recibo: ReciboParaCron, ahora: Date): DecisionCron {
  const frecuencia = normalizeFrequency(recibo.frequency);
  const ancla = normalizeAnchorMonth(recibo.anchor_month, frecuencia);
  const anio = ahora.getFullYear();
  const mesIndice = ahora.getMonth();
  const hoy = ahora.getDate();
  const mes = mesIndice + 1;
  const diasDelMes = new Date(anio, mes, 0).getDate();

  // El día de cobro de este mes y el del siguiente, cada uno con el largo de
  // SU mes: un recibo del 30 visto el 31 de enero vence el 28 de febrero, no
  // el «30 de febrero», y el aviso tiene que contar hasta ahí.
  const cobroEsteMes = dueDateFor(anio, mesIndice, recibo.due_day).getDate();
  const cobroDelSiguiente = dueDateFor(anio, mesIndice + 1, recibo.due_day).getDate();

  // El próximo día de cobro: este mes si aún no ha pasado, si no el siguiente.
  const esteMes = cobroEsteMes >= hoy;
  const dias = esteMes ? cobroEsteMes - hoy : diasDelMes - hoy + cobroDelSiguiente;
  const mesDelCobro = esteMes ? mes : (mes % 12) + 1;
  const anioDelCobro = esteMes || mes < 12 ? anio : anio + 1;

  return {
    tocaCobrarHoy: cobroEsteMes === hoy && isDueInMonth(frecuencia, ancla, mes),
    dias,
    vencimientoReal: isDueInMonth(frecuencia, ancla, mesDelCobro),
    cobro: { month: mesDelCobro, year: anioDelCobro },
  };
}

/**
 * Los dos meses en que puede caer el próximo cobro de cualquier recibo: este y
 * el siguiente, porque `decisionCron` nunca mira más lejos. Son los registros
 * que hay que leer para saber si ese cobro ya está pagado.
 */
export function mesesDelProximoCobro(ahora: Date): readonly [MesDelCobro, MesDelCobro] {
  const siguiente = new Date(ahora.getFullYear(), ahora.getMonth() + 1, 1);
  return [
    { month: ahora.getMonth() + 1, year: ahora.getFullYear() },
    { month: siguiente.getMonth() + 1, year: siguiente.getFullYear() },
  ];
}

/** La clave con que se busca si un recibo ya tiene pagado un mes. */
export function claveDelCobro(paymentId: string, mes: MesDelCobro): string {
  return `${paymentId}:${mes.year}-${mes.month}`;
}

/**
 * ¿Le queda algo por pagar a este recibo, tal como lo enseña su tarjeta? Un
 * mes atrasado, o el cobro de este mes sin pagar: la misma cuenta que la
 * pantalla (`buildPaymentAggregates`), para que el aviso no insista con un
 * recibo que la tarjeta ya da por pagado.
 *
 * Es lo que decide el aviso de un «posponer» vencido. «Posponer» solo sale en
 * una tarjeta sin pagar, y si mientras tanto se pagó, ya no hay nada que
 * recordar.
 */
export function quedaPorPagar(
  recibo: ReciboConHistoria,
  mesesPagados: readonly MesDelCobro[],
  ahora: Date,
): boolean {
  const frecuencia = normalizeFrequency(recibo.frequency);
  const { isPaidThisMonth, unpaidMonths } = buildPaymentAggregates({
    createdAt: new Date(recibo.created_at),
    dueDay: recibo.due_day,
    // Los importes no cambian qué meses quedan sin pagar.
    amount: 0,
    paidRecords: mesesPagados.map((m) => ({ month: m.month, year: m.year, amount: 0, actualAmount: null, paidAt: null })),
    now: ahora,
    frequency: frecuencia,
    anchorMonth: normalizeAnchorMonth(recibo.anchor_month, frecuencia),
    pausas: pausasDeFila(recibo),
  });
  return !isPaidThisMonth || unpaidMonths.length > 0;
}
