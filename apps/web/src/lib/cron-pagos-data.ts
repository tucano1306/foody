/**
 * cron-pagos-data.ts — lo que los avisos de pagos leen de la base para no
 * recordar lo que ya está pagado.
 *
 * La cuenta vive en cron-pagos.ts, que es puro; aquí solo están las consultas.
 * Una por ronda, nunca una por recibo: el cron recorre todos los recibos de
 * todos los usuarios.
 */

import { sql } from './db';
import {
  claveDelCobro,
  mesesDelProximoCobro,
  quedaPorPagar,
  type MesDelCobro,
  type ReciboConHistoria,
} from './cron-pagos';

/**
 * Los cobros ya pagados de estos recibos entre los que el cron puede avisar:
 * los de este mes y el siguiente, porque el próximo cobro nunca cae más lejos
 * (`mesesDelProximoCobro`). Devuelve claves de `claveDelCobro`.
 */
export async function cobrosYaPagados(ids: readonly string[], ahora: Date): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const [este, siguiente] = mesesDelProximoCobro(ahora);
  const filas = await sql`
    SELECT payment_id, month, year
    FROM payment_records
    WHERE status = 'paid'
      AND payment_id = ANY(${[...ids]}::uuid[])
      AND ((year = ${este.year} AND month = ${este.month})
        OR (year = ${siguiente.year} AND month = ${siguiente.month}))
  `;
  return new Set(
    filas.map((f) => claveDelCobro(String(f.payment_id), { month: Number(f.month), year: Number(f.year) })),
  );
}

/**
 * Los recibos, de estos, a los que les queda algo por pagar (`quedaPorPagar`).
 * Lee toda su historia de pagos porque un atraso puede ser de hace meses.
 */
export async function recibosPendientes(
  recibos: readonly (ReciboConHistoria & { readonly id: string })[],
  ahora: Date,
): Promise<Set<string>> {
  if (recibos.length === 0) return new Set();
  const filas = await sql`
    SELECT payment_id, month, year
    FROM payment_records
    WHERE status = 'paid'
      AND payment_id = ANY(${recibos.map((r) => r.id)}::uuid[])
  `;
  const pagados = new Map<string, MesDelCobro[]>();
  for (const f of filas) {
    const id = String(f.payment_id);
    const meses = pagados.get(id) ?? [];
    meses.push({ month: Number(f.month), year: Number(f.year) });
    pagados.set(id, meses);
  }
  return new Set(
    recibos.filter((r) => quedaPorPagar(r, pagados.get(r.id) ?? [], ahora)).map((r) => r.id),
  );
}
