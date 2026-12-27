/**
 * reparto-cheque.ts — a dónde va un cheque recién cobrado.
 *
 * El dueño cobra por cheques, de montos muy distintos y sin fecha fija. Para él
 * «ganas $X al mes» es una cifra inventada: lo único cierto es lo que tiene en
 * la mano hoy. Así que se reparte ESE dinero, en el orden en que duele no
 * pagar:
 *
 *  1. Lo atrasado y lo que vence pronto: recibos y mínimos de tarjetas.
 *  2. La comida y los gastos de los días que quedan.
 *  3. La cuota de las tarjetas a las que se les acaba el 0 %.
 *  4. Lo que sobre, para guardar o para las metas.
 *
 * No supone que vaya a llegar otro cheque: lo que no alcanza se dice, con su
 * fecha. No guarda nada; se vuelve a calcular con lo que falte por pagar.
 *
 * Módulo PURO. Se prueba en reparto-cheque.test.ts.
 */
import { cuotaDelMes, vencioEsteMes } from './cuota-del-mes';
import {
  DAYS_PER_MONTH,
  MS_PER_DAY,
  isCoveredByPayment,
  round2,
  toDateKey,
  type PlanInput,
} from './finance-engine';

export type GrupoDelReparto = 'pagos' | 'gastos' | 'promo';

export interface LineaDelReparto {
  key: string;
  grupo: GrupoDelReparto;
  emoji: string;
  nombre: string;
  /** YYYY-MM-DD en que vence, si vence. */
  vence: string | null;
  /** Su fecha ya pasó y sigue sin pagar. */
  atrasado: boolean;
  /** Lo que hace falta. */
  pide: number;
  /** Lo que le toca de este dinero. */
  recibe: number;
}

export interface RepartoDelCheque {
  lineas: LineaDelReparto[];
  /** Lo que queda después de cubrirlo todo. */
  sobra: number;
  /** Lo que falta para los recibos y mínimos (no para el resto). */
  faltaParaPagos: number;
  /**
   * El primer vencimiento que no se cubre y lo que falta para ESE día. Aparte
   * del total: «te faltan $300 antes del 1» no es verdad si $120 vencen el 7.
   * `null` si lo primero que falta ya está atrasado, o si no falta nada.
   */
  primeraFalta: { vence: string; monto: number } | null;
  /** Hasta qué día mira: YYYY-MM-DD. */
  hasta: string;
}

/**
 * Cuánto se mira hacia delante como mínimo. Hasta fin de mes a secas, un cheque
 * del 29 no veía la renta del día 1.
 */
const DIAS_MINIMOS = 14;

/** Menos de medio dólar no es una línea: se pintaría «$0». */
const POLVO = 0.5;

function vencimiento(now: Date, mesesDespues: number, dueDay: number): string {
  const y = now.getFullYear();
  const m = now.getMonth() + mesesDespues;
  const diasDelMes = new Date(y, m + 1, 0).getDate();
  return toDateKey(new Date(y, m, Math.min(Math.trunc(dueDay), diasDelMes)));
}

type Pendiente = Omit<LineaDelReparto, 'recibe'>;

export function repartirCheque(monto: number, input: PlanInput, now: Date = new Date()): RepartoDelCheque {
  const hoy = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const finDeMes = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const minimo = new Date(now.getFullYear(), now.getMonth(), now.getDate() + DIAS_MINIMOS);
  const limite = minimo > finDeMes ? minimo : finDeMes;
  const hasta = toDateKey(limite);
  const hoyKey = toDateKey(hoy);

  // ── 1. Recibos y mínimos ──────────────────────────────────────────────────
  const pagos: Pendiente[] = [];
  for (const p of input.fixedPayments) {
    // El que se cobra a una tarjeta no sale de la cuenta: sale al abonarla.
    if (p.onCreditCard) continue;
    const base = { grupo: 'pagos' as const, emoji: '📄', nombre: p.name };
    if (p.accumulatedDebt > 0) {
      pagos.push({ ...base, key: `atraso-${p.id}`, vence: null, atrasado: true, pide: p.accumulatedDebt });
    }
    const cobro = p.chargeAmount ?? p.amount;
    if (p.nextChargeOn && p.nextChargeOn <= hasta && cobro > 0) {
      pagos.push({ ...base, key: `recibo-${p.id}`, vence: p.nextChargeOn, atrasado: false, pide: cobro });
    }
  }

  const credits = (input.credits ?? []).filter((c) => c.balance > 0 && !isCoveredByPayment(c, input.fixedPayments));
  /** De cada tarjeta, lo que ya va arriba: su cuota del 0 % no lo pide otra vez. */
  const minimoPuesto = new Map<string, number>();
  const cuotaPendiente = new Map<string, number>();
  for (const c of credits) {
    const mes = cuotaDelMes(c, now);
    const esteMes = mes.faltaMinimo >= POLVO;
    const pide = esteMes ? mes.faltaMinimo : Math.min(c.installment, c.minimumPayment ?? c.installment);
    // La cuota del mismo vencimiento que el mínimo. Pagado ya el de este mes,
    // las dos son las del siguiente.
    cuotaPendiente.set(c.id, mes.faltaCuota >= POLVO ? mes.faltaCuota : c.installment);
    const atrasado = esteMes && vencioEsteMes(c.dueDay, now);
    const vence = c.dueDay == null ? null : vencimiento(now, esteMes ? 0 : 1, c.dueDay);
    if (pide < POLVO) continue;
    // Sin día de vencimiento solo se puede decir si falta el de este mes.
    if (vence === null ? !esteMes : vence > hasta) continue;
    minimoPuesto.set(c.id, pide);
    pagos.push({ key: `minimo-${c.id}`, grupo: 'pagos', emoji: '💳', nombre: `${c.name} · mínimo`, vence, atrasado, pide });
  }
  // Primero lo atrasado; después, por fecha.
  const orden = (p: Pendiente) => (p.atrasado ? '' : p.vence ?? hasta);
  pagos.sort((a, b) => orden(a).localeCompare(orden(b)));

  // ── 2. Comida y gastos hasta ese día ──────────────────────────────────────
  // Lo previsto que falta del mes y, si se mira más allá, los días de más al
  // ritmo de un mes normal.
  const diasDespues = Math.max(0, Math.round((limite.getTime() - finDeMes.getTime()) / MS_PER_DAY));
  const previsto = (alMes: number, gastado: number) =>
    Math.max(0, alMes - gastado) + (Math.max(0, alMes) / DAYS_PER_MONTH) * diasDespues;
  const gastos: Pendiente[] = [
    {
      key: 'super', grupo: 'gastos', emoji: '🛒', nombre: 'Súper', vence: null, atrasado: false,
      pide: previsto(input.groceriesMonthly, input.groceriesSpentThisMonth),
    },
    {
      key: 'fuera', grupo: 'gastos', emoji: '🍔', nombre: 'Fuera del súper', vence: null, atrasado: false,
      pide: previsto(input.otherExpensesMonthly ?? 0, input.otherSpend?.spentThisMonth ?? 0),
    },
  ];

  // ── 3. Tarjetas a las que se les acaba el 0 % ─────────────────────────────
  const promos: Pendiente[] = credits
    .filter((c) => c.promoEndsOn != null && c.promoEndsOn >= hoyKey)
    .sort((a, b) => (a.promoEndsOn ?? '').localeCompare(b.promoEndsOn ?? ''))
    .map((c) => ({
      key: `promo-${c.id}`, grupo: 'promo' as const, emoji: '⏳', nombre: c.name,
      vence: c.promoEndsOn ?? null, atrasado: false,
      pide: Math.max(0, (cuotaPendiente.get(c.id) ?? 0) - (minimoPuesto.get(c.id) ?? 0)),
    }));

  // ── Reparto ───────────────────────────────────────────────────────────────
  let queda = Number.isFinite(monto) && monto > 0 ? round2(monto) : 0;
  const lineas: LineaDelReparto[] = [];
  for (const p of [...pagos, ...gastos, ...promos]) {
    if (p.pide < POLVO) continue;
    const pide = round2(p.pide);
    const recibe = Math.min(pide, queda);
    queda = round2(queda - recibe);
    lineas.push({ ...p, pide, recibe });
  }

  const cortos = lineas.filter((l) => l.grupo === 'pagos' && l.recibe < l.pide);
  const primera = cortos[0];
  return {
    lineas,
    sobra: queda,
    faltaParaPagos: round2(cortos.reduce((s, l) => s + l.pide - l.recibe, 0)),
    primeraFalta: primera && !primera.atrasado && primera.vence
      ? {
          vence: primera.vence,
          monto: round2(cortos.filter((l) => l.vence === primera.vence).reduce((s, l) => s + l.pide - l.recibe, 0)),
        }
      : null,
    hasta,
  };
}
