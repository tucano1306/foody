/**
 * pausa-pagos.ts — un recibo en pausa deja de contar.
 *
 * Lo pidió el dueño así: «colocarle a un pago pausa y que no cuente más para
 * los cálculos de los gastos mensuales». En pausa, el recibo sigue en Pagos con
 * su historia, pero sale de las cuentas del mes: los totales, «Al día», el Plan
 * financiero, los avisos y el pago automático. Lo ya pagado no se toca: sigue
 * en «Pagado a la fecha» y en Computo, porque ese dinero salió de verdad.
 *
 * La pausa se guarda con fechas y no como un sí o un no, por los atrasos. Los
 * meses sin pagar se cuentan desde que se creó el recibo (payment-aggregates):
 * con un simple «pausado», al reanudar un recibo parado de octubre a enero
 * habrían aparecido de golpe tres meses «sin pagar» que nadie debía. Por eso
 * `paused_at` guarda la pausa en curso y `pausas` las ya terminadas, cada una
 * con su `desde` y su `hasta`.
 *
 * Un cobro cae en la pausa si su día de cobro llega entre que se pausó y que se
 * reanudó. Lo que ya había vencido antes de pausar se sigue debiendo: pausar
 * para lo que viene, no perdona lo atrasado.
 *
 * Módulo PURO: sin SQL y sin React. Se prueba en pausa-pagos.test.ts.
 */

export interface Pausa {
  readonly desde: Date;
  /** `null`: sigue en pausa. */
  readonly hasta: Date | null;
}

/** Una pausa terminada, como la guarda la base y como viaja a la app. */
export interface PausaGuardada {
  readonly desde: string;
  readonly hasta: string;
}

/** Lo que hace falta de un recibo para saber sus pausas. */
export interface ConPausas {
  readonly pausedAt?: string | null;
  readonly pausas?: readonly PausaGuardada[] | null;
}

function fecha(valor: unknown): Date | null {
  if (valor instanceof Date) return Number.isNaN(valor.getTime()) ? null : valor;
  if (typeof valor !== 'string' || valor.trim() === '') return null;
  const d = new Date(valor);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** La pausa en curso como texto ISO, o `null` si el recibo cuenta. */
export function pausadoDesde(valor: unknown): string | null {
  return fecha(valor)?.toISOString() ?? null;
}

/**
 * Las pausas terminadas tal como vienen de la columna JSONB `pausas`.
 *
 * Se leen a la defensiva: el driver de Neon devuelve el JSONB ya parseado,
 * pero un texto, una fila vieja o un tramo roto no pueden tumbar la lista de
 * pagos. Un tramo que no se entiende se ignora: lo peor que pasa es que sus
 * meses vuelvan a contar, que es lo que pasaba antes de que hubiera pausas.
 */
export function pausasGuardadas(valor: unknown): PausaGuardada[] {
  let lista: unknown = valor;
  if (typeof valor === 'string') {
    try {
      lista = JSON.parse(valor);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(lista)) return [];
  const out: PausaGuardada[] = [];
  for (const item of lista) {
    if (!item || typeof item !== 'object') continue;
    const desde = fecha((item as Record<string, unknown>).desde);
    const hasta = fecha((item as Record<string, unknown>).hasta);
    if (!desde || !hasta || hasta.getTime() < desde.getTime()) continue;
    out.push({ desde: desde.toISOString(), hasta: hasta.toISOString() });
  }
  return out;
}

/** Todas las pausas de un recibo, con la que sigue abierta al final. */
export function pausasDe(recibo: ConPausas): Pausa[] {
  const out: Pausa[] = (recibo.pausas ?? []).map((p) => ({ desde: new Date(p.desde), hasta: new Date(p.hasta) }));
  const abierta = fecha(recibo.pausedAt);
  if (abierta) out.push({ desde: abierta, hasta: null });
  return out;
}

/** Las pausas de una fila de `monthly_payments` (`paused_at` y `pausas`). */
export function pausasDeFila(fila: { readonly paused_at?: unknown; readonly pausas?: unknown }): Pausa[] {
  return pausasDe({ pausedAt: pausadoDesde(fila.paused_at), pausas: pausasGuardadas(fila.pausas) });
}

/**
 * ¿Cae este cobro en una pausa? `vence` es el final de su día de cobro, el
 * mismo instante con que se decide si un mes está atrasado. Pausar el mismo día
 * del cobro lo deja fuera; reanudar ese día lo vuelve a contar.
 */
export function cobroEnPausa(vence: Date, pausas: readonly Pausa[]): boolean {
  const t = vence.getTime();
  return pausas.some((p) => p.desde.getTime() <= t && (p.hasta === null || t < p.hasta.getTime()));
}

/** ¿Está en pausa ahora? */
export function estaPausado(recibo: { readonly pausedAt?: string | null }): boolean {
  return fecha(recibo.pausedAt) !== null;
}
