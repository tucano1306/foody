import { expect, it } from 'vitest';
import { tramoParaComprar } from './compra-tarjeta';

const t = (id: string, currentBalance: number, promoEndsOn: string | null = null) => ({ id, currentBalance, promoEndsOn });

it('la compra va al saldo que cobra, aunque el del 0 % deba más', () => {
  expect(tramoParaComprar([t('promo', 9000, '2026-08-01'), t('compras', 20)], '2026-06-10')?.id).toBe('compras');
});
it('con la promoción caducada, ese saldo ya es uno normal', () => {
  expect(tramoParaComprar([t('promo', 9000, '2026-05-01'), t('compras', 20)], '2026-06-10')?.id).toBe('promo');
});
it('si todo está al 0 %, no deja sin destino', () => {
  expect(tramoParaComprar([t('promo', 9000, '2026-08-01')], '2026-06-10')?.id).toBe('promo');
});
