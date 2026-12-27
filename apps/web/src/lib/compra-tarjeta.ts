/**
 * compra-tarjeta.ts — a qué saldo de la tarjeta va una compra nueva.
 *
 * Una compra apuntada dentro del saldo al 0 % parecía gratis: la app no le
 * cobraba nada mientras el banco sí, desde el día de la compra. El 0 % de una
 * transferencia o de un depósito no cubre lo que se compra después, así que
 * por defecto la compra va al saldo que cobra. Si la promoción de la tarjeta
 * también cubre compras, se puede elegir a mano.
 *
 * Módulo PURO.
 */
import { enPromocion } from './card-payment';

export interface TramoParaComprar {
  readonly id: string;
  readonly currentBalance: number;
  readonly promoEndsOn: string | null;
}

/** El saldo sin promoción viva con más deuda; sin ninguno, el primero. */
export function tramoParaComprar<T extends TramoParaComprar>(tramos: readonly T[], hoy: string): T | null {
  const sinPromo = tramos.filter((t) => !enPromocion(t, hoy)).sort((a, b) => b.currentBalance - a.currentBalance);
  return sinPromo[0] ?? tramos[0] ?? null;
}
