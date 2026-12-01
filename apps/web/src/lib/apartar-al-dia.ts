/**
 * apartar-al-dia.ts — cuánto hay que juntar cada día para tener listo un
 * pago el día que vence.
 *
 * El dueño lo pidió para cada tarjeta de Pagos: «cuánto tengo que hacer
 * diariamente para llegar a la meta de cada una». La meta es lo que hay que
 * tener el día del cobro: el importe del recibo y, si quedaron cobros sin
 * pagar, también esos, que la tarjeta ya enseña como «Ya llevas acumulado».
 * Si la cifra diaria los dejara fuera, la tarjeta diría dos cosas distintas.
 *
 * Se reparte entre los días que dice la propia tarjeta («En 2 días»): los que
 * quedan ANTES del cobro. Un pago automático sale temprano el mismo día del
 * vencimiento, y ese día ya no da tiempo a juntar nada.
 *
 * Se cuenta en centavos enteros y se redondea HACIA ARRIBA:
 * - Hacia arriba, porque la cifra promete llegar. $18.10 en 30 días son
 *   $0.6033 al día: con $0.60 se juntan $18.00 y faltan diez centavos; con
 *   $0.61, sí se llega.
 * - En centavos, porque en coma flotante $300.10 ÷ 2 pasado a centavos da
 *   15005.000000000002, y redondear eso hacia arriba pedía $150.06 por un
 *   pago que se cubre justo con $150.05.
 *
 * La cuenta supone que hoy no hay nada apartado: la app no sabe lo que cada
 * quien guarda. Por eso la cifra sube cada día que pasa sin juntar nada.
 *
 * Módulo PURO: sin React y sin fechas. Se prueba en apartar-al-dia.test.ts.
 */

export interface ApartarAlDia {
  /** Lo que hay que juntar cada día, en la moneda del pago. */
  readonly porDia: number;
  /** Lo que hay que tener el día del cobro: el recibo más lo atrasado. */
  readonly meta: number;
  /** Días que quedan para juntarlo. */
  readonly dias: number;
}

/**
 * - `importe`: lo que cobra el recibo cada vez.
 * - `cobrosAtrasados`: cuántos cobros anteriores siguen sin pagar.
 * - `diasParaVencer`: los de la tarjeta (0 = vence hoy; negativo = ya venció).
 *
 * Devuelve `null` cuando no hay nada que repartir:
 * - Si vence hoy o ya venció, no quedan días: hace falta todo ya, y la
 *   tarjeta lo dice con «Vence hoy» o «Venció hace…».
 * - Un importe que no es positivo (un variable sin estimar) no tiene meta.
 */
export function apartarAlDia(
  importe: number,
  cobrosAtrasados: number,
  diasParaVencer: number,
): ApartarAlDia | null {
  if (!Number.isFinite(importe) || importe <= 0) return null;
  if (!Number.isFinite(diasParaVencer)) return null;
  // Los días llegan enteros (`daysUntilNextDue` redondea). Si alguna vez no,
  // se cuenta por lo bajo: con un día menos la cifra sale mayor, nunca corta.
  const dias = Math.floor(diasParaVencer);
  if (dias < 1) return null;
  const atrasados = Number.isFinite(cobrosAtrasados) && cobrosAtrasados > 0 ? Math.floor(cobrosAtrasados) : 0;
  const centavos = Math.round(importe * 100) * (1 + atrasados);
  return { porDia: Math.ceil(centavos / dias) / 100, meta: centavos / 100, dias };
}
