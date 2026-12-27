/**
 * dinero-data.ts — lo que «Mi dinero» lee y guarda en la base.
 *
 * Las cuentas están en `dinero.ts` (puro). Aquí se junta lo que ya calculan el
 * Plan y Deudas —para que las tres pantallas digan la misma cifra— con tres
 * consultas propias: el gasto por mes y categoría, los recibos con lo que se
 * pagó cada vez, y las cuentas apuntadas a mano.
 */
import { sql } from '@/lib/db';
import { APP_TZ } from '@/lib/app-time';
import { hoyEnMiami } from '@/lib/ahorro-data';
import { cardTitle, enPromocion, estimateCardMinimum } from '@/lib/card-payment';
import { minimoSegunCondiciones } from '@/lib/condiciones-credito';
import { cierreSinCuadrar, diaDeVencimiento } from '@/lib/cuadre-tarjeta';
import { listDebts, type DebtWithProjection, type DebtsSnapshot } from '@/lib/debt-data';
import { monthlyInterestOf, monthlyRateAfterPromo } from '@/lib/debt-engine';
import {
  avisos,
  dineroAMano,
  leerObjetivos,
  leerTopes,
  loQueViene,
  proximoDia,
  subidas,
  TIPOS_DE_CUENTA,
  type Aviso,
  type Cuenta,
  type GastoDelMes,
  type IngresoDelAnio,
  type ObjetivoId,
  type Recurrente,
  type TarjetaVista,
  type TipoDeCuenta,
  type Vencimiento,
} from '@/lib/dinero';
import { countsInMonth, monthlyRate, type IncomeSource } from '@/lib/finance-engine';
import { getFinancePlan } from '@/lib/finance-data';
import { monthlyCost, normalizeFrequency } from '@/lib/payment-frequency';

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number.parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

export interface MetaDeAhorro {
  id: string;
  nombre: string;
  emoji: string;
  tipo: string;
  guardado: number;
  objetivo: number;
  fecha: string | null;
}

export interface DineroPayload {
  hoy: string;
  /** null: aún no ha elegido, y la pantalla enseña todo. */
  objetivos: ObjetivoId[] | null;
  topes: Record<string, number>;
  /** El tope del súper, que se pone en Presupuesto. 0 = sin tope. */
  topeDelSuper: number;
  cuentas: Cuenta[];
  /** El último saldo de «Tu ahorro», para quien aún no tiene cuentas aquí. */
  ultimoSaldo: { monto: number; dia: string } | null;
  tarjetas: TarjetaVista[];
  /** Lo que se debe en total, préstamos incluidos. */
  debes: number;
  interesMes: number;
  libreDeDeudas: string | null;
  /** En qué orden conviene pagarlas: la que más cobra, primero. */
  ordenDePago: string[];
  gastos: GastoDelMes[];
  recurrentes: Recurrente[];
  vencimientos: Vencimiento[];
  avisos: Aviso[];
  metas: MetaDeAhorro[];
  /** Lo que entró y salió cada mes, del ahorro del Plan. */
  meses: { mes: string; entro: number; salio: number }[];
  /** Lo que cuesta un mes sin elegir nada: recibos, súper y mínimos. */
  esencialAlMes: number;
  /** De lo de este mes, lo que queda libre según el Plan. */
  libre: number;
  ingresosDelAnio: Record<string, IngresoDelAnio[]>;
}

let listo = false;

/**
 * `dinero_cuentas`: las cuentas que el usuario apunta a mano, porque aquí no
 * hay banco conectado. `dinero_ajustes`: qué objetivos eligió y sus topes por
 * categoría; una fila por usuario.
 */
export async function ensureDineroSchema(): Promise<void> {
  if (listo) return;
  await sql`
    CREATE TABLE IF NOT EXISTS dinero_cuentas (
      id          UUID          PRIMARY KEY,
      user_id     UUID          NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      nombre      VARCHAR(80)   NOT NULL,
      tipo        VARCHAR(12)   NOT NULL,
      saldo       DECIMAL(12,2) NOT NULL,
      updated_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
      created_at  TIMESTAMPTZ   NOT NULL DEFAULT now()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_dinero_cuentas_user ON dinero_cuentas (user_id)`;
  await sql`
    CREATE TABLE IF NOT EXISTS dinero_ajustes (
      user_id    UUID        PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
      objetivos  JSONB,
      topes      JSONB,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  listo = true;
}

async function leerCuentas(userId: string): Promise<Cuenta[]> {
  const rows = await sql`
    SELECT id, nombre, tipo, saldo, TO_CHAR(updated_at AT TIME ZONE ${APP_TZ}::text, 'YYYY-MM-DD') AS dia
      FROM dinero_cuentas WHERE user_id = ${userId} ORDER BY created_at ASC
  `;
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    nombre: String(r.nombre),
    tipo: TIPOS_DE_CUENTA.find((t) => t.id === r.tipo)?.id ?? 'corriente',
    saldo: num(r.saldo),
    actualizada: String(r.dia),
  }));
}

export async function guardarCuenta(
  userId: string,
  cuenta: { id: string; nombre: string; tipo: TipoDeCuenta; saldo: number },
): Promise<boolean> {
  await ensureDineroSchema();
  // El WHERE del UPDATE impide pisar la cuenta de otro usuario con su id.
  const rows = await sql`
    INSERT INTO dinero_cuentas (id, user_id, nombre, tipo, saldo)
    VALUES (${cuenta.id}, ${userId}, ${cuenta.nombre}, ${cuenta.tipo}, ${cuenta.saldo})
    ON CONFLICT (id) DO UPDATE SET nombre = EXCLUDED.nombre, tipo = EXCLUDED.tipo, saldo = EXCLUDED.saldo, updated_at = now()
      WHERE dinero_cuentas.user_id = ${userId}
    RETURNING id
  `;
  return rows.length > 0;
}

export async function borrarCuenta(userId: string, id: string): Promise<boolean> {
  await ensureDineroSchema();
  const rows = await sql`DELETE FROM dinero_cuentas WHERE id = ${id} AND user_id = ${userId} RETURNING id`;
  return rows.length > 0;
}

/** Guarda solo lo que llega: elegir objetivos no borra los topes, ni al revés. */
export async function guardarAjustes(
  userId: string,
  a: { objetivos?: ObjetivoId[]; topes?: Record<string, number> },
): Promise<void> {
  await ensureDineroSchema();
  const objetivos = a.objetivos ? JSON.stringify(a.objetivos) : null;
  const topes = a.topes ? JSON.stringify(a.topes) : null;
  await sql`
    INSERT INTO dinero_ajustes (user_id, objetivos, topes)
    VALUES (${userId}, ${objetivos}::jsonb, ${topes}::jsonb)
    ON CONFLICT (user_id) DO UPDATE SET
      objetivos = COALESCE(EXCLUDED.objetivos, dinero_ajustes.objetivos),
      topes = COALESCE(EXCLUDED.topes, dinero_ajustes.topes),
      updated_at = now()
  `;
}

/**
 * El gasto por mes y categoría desde enero del año pasado: los meses de la
 * gráfica y los dos años que hacen falta en época de impuestos. Llega ya
 * sumado, así que son unas decenas de filas.
 *
 * Es GASTO, no salidas de la cuenta: lo comprado con tarjeta cuenta el día de
 * la compra y el abono a la tarjeta no cuenta, porque sería lo mismo dos
 * veces. Un interés sí es gasto. Las fechas, con la regla de `app-time.ts`.
 */
async function leerGastos(userId: string, hoy: string): Promise<GastoDelMes[]> {
  const tz = APP_TZ;
  const desde = `${Number(hoy.slice(0, 4)) - 1}-01`;
  const rows = await sql`
    WITH e AS (
      SELECT TO_CHAR(CASE WHEN v.date = DATE_TRUNC('day', v.date AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                          THEN v.date AT TIME ZONE 'UTC' ELSE v.date AT TIME ZONE ${tz}::text END, 'YYYY-MM') AS mes,
             v.kind::text AS categoria, v.amount AS total,
             v.amount * COALESCE(v.business_share, 0) / 100 AS negocio
        FROM trip_kind_amounts v WHERE v.user_id = ${userId}
      UNION ALL
      SELECT TO_CHAR(CASE WHEN r.paid_at = DATE_TRUNC('day', r.paid_at) THEN r.paid_at
                          ELSE (r.paid_at AT TIME ZONE 'UTC') AT TIME ZONE ${tz}::text END, 'YYYY-MM'),
             'recibo:' || COALESCE(p.category::text, 'other'), COALESCE(r.actual_amount, r.amount),
             COALESCE(r.actual_amount, r.amount) * COALESCE(p.business_share, 0) / 100
        FROM payment_records r JOIN monthly_payments p ON p.id = r.payment_id
       WHERE r.user_id = ${userId} AND r.status = 'paid' AND r.paid_at IS NOT NULL
      UNION ALL
      SELECT TO_CHAR(m.occurred_at AT TIME ZONE ${tz}::text, 'YYYY-MM'), 'intereses', m.amount,
             m.amount * COALESCE(d.business_share, 0) / 100
        FROM debt_movements m JOIN debts d ON d.id = m.debt_id
       WHERE m.user_id = ${userId} AND m.kind IN ('interest', 'fee') AND COALESCE(d.status, 'active') <> 'archived'
    )
    SELECT mes, categoria, SUM(total) AS total, SUM(negocio) AS negocio
      FROM e WHERE mes >= ${desde} GROUP BY 1, 2
  `;
  return (rows as Record<string, unknown>[]).map((r) => ({
    mes: String(r.mes), categoria: String(r.categoria), total: round2(num(r.total)), negocio: round2(num(r.negocio)),
  }));
}

/** Los recibos activos con sus últimos pagos. En pausa no se cobran: no entran. */
async function leerRecurrentes(userId: string): Promise<Recurrente[]> {
  const rows = await sql`
    SELECT p.id, p.name, p.category::text AS category, p.amount, p.frequency, p.is_variable_amount,
           COALESCE((SELECT json_agg(json_build_object('dia', TO_CHAR(x.paid_at, 'YYYY-MM-DD'), 'monto', x.monto) ORDER BY x.paid_at)
              FROM (SELECT r.paid_at, COALESCE(r.actual_amount, r.amount) AS monto FROM payment_records r
                     WHERE r.payment_id = p.id AND r.status = 'paid' AND r.paid_at IS NOT NULL
                     ORDER BY r.paid_at DESC LIMIT 6) x), '[]'::json) AS pagado
      FROM monthly_payments p
     WHERE p.user_id = ${userId} AND p.is_active = true AND p.paused_at IS NULL
  `;
  return (rows as Record<string, unknown>[])
    .map((r) => ({
      id: String(r.id),
      nombre: String(r.name ?? ''),
      categoria: String(r.category ?? 'other'),
      mensual: round2(monthlyCost(num(r.amount), normalizeFrequency(r.frequency))),
      cargo: num(r.amount),
      variable: r.is_variable_amount === true,
      pagado: (Array.isArray(r.pagado) ? r.pagado : []).map((p: { dia: string; monto: unknown }) => ({ dia: p.dia, monto: num(p.monto) })),
    }))
    .sort((a, b) => b.mensual - a.mensual);
}

/** Cada tarjeta entera (sus saldos juntos) y cada préstamo, como los enseña Deudas. */
export function tarjetasDe(s: Pick<DebtsSnapshot, 'debts' | 'cardStatements' | 'creditTerms'>, hoy: string): TarjetaVista[] {
  const grupos = new Map<string, DebtWithProjection[]>();
  for (const d of s.debts) {
    if (d.currentBalance <= 0 && !d.cardGroup) continue;
    const clave = d.cardGroup ?? d.id;
    grupos.set(clave, [...(grupos.get(clave) ?? []), d]);
  }
  const out: TarjetaVista[] = [];
  for (const [id, todos] of grupos) {
    const tramos = todos.filter((t) => t.currentBalance > 0);
    const esTarjeta = todos.some((t) => t.kind === 'credit_card' || t.kind === 'store');
    // Una tarjeta pagada sigue contando: su línea sin usar baja el uso total.
    if (tramos.length === 0 && !esTarjeta) continue;
    const estado = s.cardStatements?.[id] ?? null;
    const sinCuadrar = cierreSinCuadrar(estado, todos[0].statementDay, hoy);
    const vigente = estado && !sinCuadrar ? estado : null;

    let falta: number;
    let vence: string | null;
    if (vigente) {
      falta = round2(Math.max(0, vigente.minimumDue - vigente.paidSinceClosing));
      vence = vigente.dueDate;
    } else {
      const dia = diaDeVencimiento(todos);
      vence = dia ? proximoDia(dia, hoy) : null;
      if (esTarjeta) {
        const partes = tramos.map((t) => ({ principal: t.breakdown.principalOwed, interest: t.breakdown.interestOwed, fees: t.breakdown.feesOwed }));
        const terminos = s.creditTerms?.[id];
        falta = terminos ? minimoSegunCondiciones(terminos, partes) : estimateCardMinimum(partes);
      } else {
        falta = round2(tramos.reduce((n, t) => n + t.projection.installment, 0));
      }
    }
    const limites = todos.map((t) => t.creditLimit ?? 0);
    const tasas = todos.map((t) => t.rateAfterPromo ?? (t.ratePeriod === 'monthly' ? t.rate * 12 : t.rate));
    out.push({
      id,
      nombre: todos.length > 1 ? cardTitle(todos) : todos[0].name,
      saldo: round2(tramos.reduce((n, t) => n + t.currentBalance, 0)),
      // El límite es de la tarjeta, no de cada saldo: el mayor, nunca la suma.
      limite: Math.max(...limites) > 0 ? Math.max(...limites) : null,
      interesMes: round2(tramos.reduce((n, t) => n + t.projection.monthlyInterest, 0)),
      apr: Math.max(0, ...tasas),
      falta: tramos.length === 0 ? 0 : falta,
      vence,
      estimado: !vigente && esTarjeta,
      enUnRecibo: todos.some((t) => t.linkedPaymentId !== null),
      esTarjeta,
      sinCuadrar: tramos.length === 0 ? null : sinCuadrar,
      promos: tramos
        .filter((t) => t.promoEndsOn && (t.rateAfterPromo ?? 0) > 0 && enPromocion(t, hoy))
        .map((t) => ({
          saldo: t.currentBalance,
          fin: (t.promoEndsOn as string).slice(0, 10),
          interesMes: round2(monthlyInterestOf(t.currentBalance, monthlyRateAfterPromo(t.rateAfterPromo as number))),
        })),
    });
  }
  return out.sort((a, b) => b.saldo - a.saldo);
}

/** Lo que puso cada fuente en un año: el acumulado tal cual, los cheques sumados. */
export function ingresosDe(incomes: readonly IncomeSource[], anio: string, hoy: string): IngresoDelAnio[] {
  const por = new Map<string, IngresoDelAnio>();
  const ultimoMes = anio === hoy.slice(0, 4) ? Number(hoy.slice(5, 7)) : 12;
  for (const i of incomes) {
    let total = 0;
    if (i.frequency === 'one_time') total = i.receivedOn?.startsWith(anio) ? i.amount : 0;
    else if (i.frequency === 'ytd') total = i.asOf?.startsWith(anio) ? i.amount : 0;
    else if (i.isActive && i.receivedOn) {
      // Desde el mes en que se registró: antes, la app no sabe si existía.
      for (let m = 1; m <= ultimoMes; m++) {
        const mes = `${anio}-${String(m).padStart(2, '0')}`;
        const cuando = new Date(Date.UTC(Number(anio), m - 1, 15, 12));
        if (mes >= i.receivedOn.slice(0, 7) && countsInMonth(i, cuando)) total += monthlyRate(i, cuando);
      }
    }
    if (total <= 0) continue;
    // Los cheques del mismo pagador van en una línea, aunque se escribiera
    // con otra mayúscula.
    const clave = i.name.trim().toLowerCase();
    const fila = por.get(clave) ?? { nombre: i.name.trim(), total: 0, negocio: 0 };
    fila.total = round2(fila.total + total);
    fila.negocio = round2(fila.negocio + (total * (i.businessShare ?? 0)) / 100);
    por.set(clave, fila);
  }
  return [...por.values()].sort((a, b) => b.total - a.total);
}

export async function getDinero(userId: string): Promise<DineroPayload> {
  await ensureDineroSchema();
  const hoy = hoyEnMiami();
  // El Plan primero: crea lo que falte del esquema y cobra el interés
  // pendiente, y lo demás lee ya ese saldo.
  const plan = await getFinancePlan(userId);
  const [snapshot, cuentas, ajustes, gastos, recurrentes] = await Promise.all([
    listDebts(userId),
    leerCuentas(userId),
    sql`SELECT objetivos, topes FROM dinero_ajustes WHERE user_id = ${userId}`,
    // Cada bloque puede faltar sin tirar la pantalla.
    leerGastos(userId, hoy).catch(() => [] as GastoDelMes[]),
    leerRecurrentes(userId).catch(() => [] as Recurrente[]),
  ]);

  const ajuste = (ajustes[0] ?? {}) as { objetivos?: unknown; topes?: unknown };
  const tarjetas = tarjetasDe(snapshot, hoy);
  const vencimientos = loQueViene(plan.payments, tarjetas, hoy);
  const ahorro = plan.ahorro?.completo ?? null;
  const cash = plan.cashFlow;
  const anio = hoy.slice(0, 4);
  const anterior = String(Number(anio) - 1);

  return {
    hoy,
    objetivos: Array.isArray(ajuste.objetivos) ? leerObjetivos(ajuste.objetivos) : null,
    topes: leerTopes(ajuste.topes),
    topeDelSuper: plan.groceries.limit,
    cuentas,
    ultimoSaldo: ahorro?.saldo ? { monto: ahorro.saldo.monto, dia: ahorro.saldo.dia } : null,
    tarjetas,
    debes: round2(tarjetas.reduce((n, t) => n + t.saldo, 0)),
    interesMes: round2(tarjetas.reduce((n, t) => n + t.interesMes, 0)),
    libreDeDeudas: snapshot.portfolio.freeDate,
    ordenDePago: [...tarjetas].filter((t) => t.saldo > 0).sort((a, b) => b.interesMes / b.saldo - a.interesMes / a.saldo || a.saldo - b.saldo).map((t) => t.id),
    gastos,
    recurrentes,
    vencimientos,
    avisos: avisos({
      hoy, vencimientos, tarjetas, subidas: subidas(recurrentes), gastos,
      aMano: cuentas.length > 0 ? dineroAMano(cuentas) : null,
    }),
    metas: plan.rawGoals
      .filter((g) => g.status === 'active' && !g.debtId && g.kind !== 'debt')
      .map((g) => ({ id: g.id, nombre: g.name, emoji: g.emoji, tipo: g.kind, guardado: g.savedAmount, objetivo: g.targetAmount, fecha: g.targetDate })),
    meses: (ahorro?.meses ?? []).slice(-6).map((m) => ({ mes: m.mes, entro: m.entro, salio: m.salioTotal })),
    // Los mínimos sin lo que se abonó de más: eso fue una decisión, no un gasto.
    esencialAlMes: round2(cash.fixedPayments + cash.groceriesEstimate + cash.creditMinimums - cash.creditPaidExtra),
    libre: cash.afterObligations,
    ingresosDelAnio: { [anio]: ingresosDe(plan.incomes, anio, hoy), [anterior]: ingresosDe(plan.incomes, anterior, hoy) },
  };
}
