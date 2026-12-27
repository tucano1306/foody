/**
 * finance-data.ts — capa de datos del Plan Financiero.
 *
 * Junta las tres fuentes que ya tiene la app —ingresos declarados por el
 * usuario, pagos mensuales (con su deuda acumulada) y el gasto real de super—
 * y se las pasa al motor puro de finance-engine.ts.
 *
 * Igual que budget-data.ts, vive fuera de los route handlers para poder usarse
 * también desde el render server-side de la página.
 */
import { randomUUID } from 'node:crypto';
import { sql } from '@/lib/db';
import { aCampoDeFecha, APP_TZ, diaDeHoy } from '@/lib/app-time';
import { completarAhorro, leerAhorro, type AhorroDelPlan } from '@/lib/ahorro-data';
import { getBudgetData } from '@/lib/budget-data';
import {
  abonosDelMes,
  devengarPendiente,
  getDebt,
  listCreditsForPlan,
  type AbonoDelMes,
  type CreditForPlan,
  type DebtWithProjection,
} from '@/lib/debt-data';
import { fechaQueProponeLaDeuda, proponerMetas, type PorQueNo } from '@/lib/deuda-a-meta';
import { monthlyCost, normalizeAnchorMonth, normalizeFrequency } from '@/lib/payment-frequency';
import { normalizeShare } from '@/lib/expense-scope';
import { normalizeExpenseKind } from '@/lib/expense-kind';
import { findDuplicateObligations, type DuplicateSuspect } from '@/lib/duplicate-obligations';
import { ensureExpenseKindSchema, ensureExpenseScopeSchema, ensureTripSplitsSchema } from '@/lib/ensure-schema';
import { buildPaymentAggregates, proximoCobro, type PaidRecordInput } from '@/lib/payment-aggregates';
import { pausasDeFila } from '@/lib/pausa-pagos';
import {
  computeGroceryInsight,
  type CategorySpendInput,
  type GroceryInsight,
  type MonthTotal,
  type StoreSpend,
} from '@/lib/grocery-insights';
import {
  computeOtherSpend,
  EMPTY_OTHER_SPEND,
  type KindSpendInput,
  type OtherSpendInsight,
  type PlaceSpend,
} from '@/lib/other-spend';
import {
  buildFinancePlan,
  goalWithDebt,
  type CreditInput,
  type FinanceGoal,
  type FinancePlan,
  type FixedPaymentInput,
  type GoalKind,
  type GoalStatus,
  type IncomeFrequency,
  type IncomeSource,
  type PlanInput,
  type SettledCreditInput,
} from '@/lib/finance-engine';

export const GOAL_KINDS: readonly GoalKind[] = ['trip', 'debt', 'project', 'purchase', 'emergency'];
export const GOAL_STATUSES: readonly GoalStatus[] = ['active', 'paused', 'done'];
export const INCOME_FREQUENCIES: readonly IncomeFrequency[] = ['monthly', 'biweekly', 'weekly', 'yearly', 'ytd', 'one_time'];

export interface GoalContribution {
  id: string;
  goalId: string;
  amount: number;
  note: string | null;
  createdAt: string;
}

export interface FinancePlanPayload extends FinancePlan {
  incomes: IncomeSource[];
  rawGoals: FinanceGoal[];
  contributions: GoalContribution[];
  /** Análisis de las compras reales que alimenta el plan. */
  groceries: GroceryInsight;
  /** El gasto que NO es super: comida fuera, farmacia, gasolina, hogar. */
  otherSpend: OtherSpendInsight;
  /**
   * Porcentajes de negocio ponderados del mes, uno por bloque de gasto.
   *
   * Viajan al cliente porque el interruptor «contar el negocio en el plan»
   * RECALCULA el plan con el mismo motor puro; sin ellos ese recálculo dejaba
   * el super y los gastos de fuera enteros del lado personal, que es justo lo
   * que el interruptor promete quitar.
   */
  groceriesBusinessShare: number;
  otherBusinessShare: number;
  /** Cuotas que podrían estar ya cobradas como pago mensual, sin resolver. */
  duplicateObligations: DuplicateSuspect[];
  /** Totales de super por mes (para la mini gráfica de tendencia). */
  history: MonthTotal[];
  payments: FixedPaymentInput[];
  /** Tarjetas y créditos que alimentan el plan: su cuota es compromiso del mes. */
  credits: CreditForPlan[];
  /** Las deudas liquidadas a las que se abonó este mes: su dinero ya salió. */
  settledCredits: SettledCreditInput[];
  /**
   * Lo que quedó cada mes y cuánto deberías tener (ver `lib/ahorro.ts`), ya
   * calculado en los dos ámbitos. `null` si no se pudo leer: el resto del
   * Plan no depende de esto.
   */
  ahorro: AhorroDelPlan | null;
}

let schemaReady = false;

export async function ensureFinanceSchema(): Promise<void> {
  if (schemaReady) return;

  await sql`
    CREATE TABLE IF NOT EXISTS finance_income_sources (
      id         UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id    UUID          NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      name       VARCHAR(120)  NOT NULL,
      amount     DECIMAL(12,2) NOT NULL DEFAULT 0,
      frequency  VARCHAR(20)   NOT NULL DEFAULT 'monthly',
      is_active  BOOLEAN       NOT NULL DEFAULT true,
      note       TEXT          NULL,
      created_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ   NOT NULL DEFAULT now()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_income_user ON finance_income_sources (user_id, is_active)`;
  // El día en que entró el dinero. Solo lo usa `one_time`: sin fecha, un cheque
  // no sabe a qué mes pertenece y no puede dejar de contar en el siguiente.
  await sql`ALTER TABLE finance_income_sources ADD COLUMN IF NOT EXISTS received_on DATE`;
  // Cuándo se apuntó la CIFRA, que no es `updated_at`: apagar y encender un
  // ingreso lo toca, y no cambia lo cobrado. Un acumulado del año solo cuenta
  // el mes de esta fecha (ver `asOf` en finance-engine.ts). Sin valor, manda
  // `created_at`, así que los ingresos de antes no necesitan migración.
  await sql`ALTER TABLE finance_income_sources ADD COLUMN IF NOT EXISTS amount_as_of TIMESTAMPTZ`;

  await sql`
    CREATE TABLE IF NOT EXISTS finance_goals (
      id               UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id          UUID          NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      name             VARCHAR(160)  NOT NULL,
      emoji            VARCHAR(12)   NOT NULL DEFAULT '🎯',
      kind             VARCHAR(20)   NOT NULL DEFAULT 'project',
      target_amount    DECIMAL(12,2) NOT NULL,
      saved_amount     DECIMAL(12,2) NOT NULL DEFAULT 0,
      target_date      DATE          NULL,
      priority         SMALLINT      NOT NULL DEFAULT 2,
      monthly_override DECIMAL(12,2) NULL,
      status           VARCHAR(12)   NOT NULL DEFAULT 'active',
      note             TEXT          NULL,
      created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
      updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_goals_user ON finance_goals (user_id, status)`;
  // La deuda que esta meta liquida. ON DELETE SET NULL: borrar la tarjeta no
  // borra la meta, la desengancha — el usuario decidió perseguir ese objetivo,
  // y eso sobrevive a que deje de seguir la deuda en la app.
  await sql`ALTER TABLE finance_goals ADD COLUMN IF NOT EXISTS debt_id UUID`;
  await sql`
    DO $$ BEGIN
      ALTER TABLE finance_goals ADD CONSTRAINT fk_goals_debt
        FOREIGN KEY (debt_id) REFERENCES debts(id) ON DELETE SET NULL;
    EXCEPTION WHEN duplicate_object THEN NULL;
    WHEN undefined_table THEN NULL;
    END $$`;
  // La fecha de la meta la pone la deuda (ver `dateFollowsDebt`). Sin DEFAULT
  // a propósito: NULL significa «de antes de esta columna», y es lo que deja
  // distinguir las metas viejas para decidirlas UNA vez, aquí abajo.
  await sql`ALTER TABLE finance_goals ADD COLUMN IF NOT EXISTS date_follows_debt BOOLEAN`;
  // Las metas que ya existían: siguen a la deuda las que se pasaron desde
  // Deudas, que nacieron con la fecha que la deuda propuso y llevan esa nota.
  // Una enganchada a mano desde el formulario lleva la fecha que tecleó su
  // dueño, y esa no se toca. Después de la primera vez no queda ningún NULL y
  // esto no escribe nada.
  //
  // Con `.catch`: si esto fallara, las metas viejas se quedan en NULL, que se
  // lee como «fecha propia» —lo que hacían hasta hoy—, y el Plan carga igual.
  await sql`
    UPDATE finance_goals
       SET date_follows_debt = (debt_id IS NOT NULL AND COALESCE(note, '') LIKE 'Pasada desde Deudas.%')
     WHERE date_follows_debt IS NULL
  `.catch(() => undefined);

  await sql`
    CREATE TABLE IF NOT EXISTS finance_goal_contributions (
      id         UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
      goal_id    UUID          NOT NULL REFERENCES finance_goals("id") ON DELETE CASCADE,
      user_id    UUID          NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      amount     DECIMAL(12,2) NOT NULL,
      note       TEXT          NULL,
      created_at TIMESTAMPTZ   NOT NULL DEFAULT now()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_contrib_goal ON finance_goal_contributions (goal_id, created_at DESC)`;

  // Los ingresos también se reparten personal/negocio: sin esto el negocio
  // solo tendría gastos y siempre parecería estar en pérdidas.
  await ensureExpenseScopeSchema();

  schemaReady = true;
}

// ─── Mapeo de filas ───────────────────────────────────────────────────────────

function num(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value);
    return Number.isNaN(parsed) ? fallback : parsed;
  }
  return fallback;
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

/** Las columnas DATE llegan como Date o "YYYY-MM-DD…"; siempre salen YYYY-MM-DD. */
function dateKey(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) {
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, '0');
    const d = String(value.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const text = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

export function mapGoalRow(row: Record<string, unknown>): FinanceGoal {
  const kind = String(row.kind ?? 'project') as GoalKind;
  const status = String(row.status ?? 'active') as GoalStatus;
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    emoji: String(row.emoji ?? '🎯'),
    kind: GOAL_KINDS.includes(kind) ? kind : 'project',
    targetAmount: num(row.target_amount),
    savedAmount: num(row.saved_amount),
    targetDate: dateKey(row.target_date),
    debtId: (row.debt_id as string | null | undefined) ?? null,
    dateFollowsDebt: row.date_follows_debt === true,
    priority: Math.trunc(num(row.priority, 2)),
    monthlyOverride: row.monthly_override == null ? null : num(row.monthly_override),
    status: GOAL_STATUSES.includes(status) ? status : 'active',
    note: (row.note as string | null) ?? null,
    createdAt: iso(row.created_at),
  };
}

export function mapIncomeRow(row: Record<string, unknown>): IncomeSource {
  const frequency = String(row.frequency ?? 'monthly') as IncomeFrequency;
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    amount: num(row.amount),
    frequency: INCOME_FREQUENCIES.includes(frequency) ? frequency : 'monthly',
    isActive: row.is_active == null ? true : Boolean(row.is_active),
    note: (row.note as string | null) ?? null,
    businessShare: normalizeShare(row.business_share),
    // Sin fecha propia manda el día en que se registró: un cheque anotado
    // siempre pertenece a algún mes, nunca a ninguno.
    receivedOn: dateKey(row.received_on) ?? dateKey(row.created_at),
    // El día en Miami, no en UTC: un acumulado puesto al día el 31 a las 23:30
    // es de ese mes, no del siguiente.
    asOf: aCampoDeFecha(iso(row.amount_as_of ?? row.created_at)),
  };
}

function mapContributionRow(row: Record<string, unknown>): GoalContribution {
  return {
    id: String(row.id),
    goalId: String(row.goal_id),
    amount: num(row.amount),
    note: (row.note as string | null) ?? null,
    createdAt: iso(row.created_at),
  };
}

// ─── Pagos fijos (reutiliza los agregados de la sección Pagos) ────────────────

/**
 * Exportada para su prueba: la consulta y el mapeo se equivocan juntos.
 *
 * `frequency` y `anchor_month` faltaban en el SELECT desde que existen los
 * recibos cada varios meses. El mapeo de abajo los leía, recibía `undefined`
 * y caía a «mensual»: un seguro semestral de $120, pagado en marzo, contaba
 * $120 enteros cada mes y salía «atrasado» en abril, con el consejero
 * pidiendo ponerse al día con algo que no vence hasta septiembre.
 */
export async function loadFixedPayments(userId: string): Promise<FixedPaymentInput[]> {
  // Los recibos en pausa no entran en el plan: no salen de la cuenta mientras
  // estén parados (lib/pausa-pagos.ts). Y una deuda enlazada a uno de ellos
  // vuelve a restar su cuota, porque el recibo ya no la cubre
  // (isCoveredByPayment busca el recibo en esta lista).
  const [rows, paidRows] = await Promise.all([
    sql`SELECT id, name, amount, due_day, frequency, anchor_month, created_at, business_share, pausas, payment_method FROM monthly_payments WHERE user_id = ${userId} AND is_active = true AND paused_at IS NULL ORDER BY due_day ASC`,
    sql`SELECT payment_id, month, year, amount, actual_amount, paid_at FROM payment_records WHERE user_id = ${userId} AND status = 'paid'`,
  ]);

  const paidByPayment = new Map<string, PaidRecordInput[]>();
  for (const rec of paidRows) {
    const pid = String(rec.payment_id);
    const list = paidByPayment.get(pid) ?? [];
    list.push({
      month: Math.trunc(num(rec.month)),
      year: Math.trunc(num(rec.year)),
      amount: num(rec.amount),
      actualAmount: rec.actual_amount == null ? null : num(rec.actual_amount),
      paidAt: rec.paid_at == null ? null : iso(rec.paid_at),
    });
    paidByPayment.set(pid, list);
  }

  return rows.map((row) => {
    const id = String(row.id);
    // Dos importes distintos y los dos hacen falta:
    //
    //   `amount`      lo que se cobra CADA VEZ. Es lo que se debe si se pasa un
    //                 cobro, asi que es el que va a los atrasos.
    //   `monthlyCost` lo que ese recibo cuesta AL MES. Es lo que resta el plan.
    //
    // Para un mensual son la misma cifra; para el seguro del coche que se paga
    // cada seis meses, no. Confundirlos multiplicaba ese gasto por seis.
    const amount = num(row.amount);
    const dueDay = Math.trunc(num(row.due_day, 1));
    const frequency = normalizeFrequency(row.frequency);
    const anchorMonth = normalizeAnchorMonth(row.anchor_month, frequency);
    const aggregates = buildPaymentAggregates({
      createdAt: new Date(row.created_at as string),
      dueDay,
      amount,
      paidRecords: paidByPayment.get(id) ?? [],
      frequency,
      anchorMonth,
      // Las pausas ya terminadas: sus meses no son atrasos.
      pausas: pausasDeFila(row),
    });
    return {
      id,
      name: String(row.name ?? ''),
      amount: monthlyCost(amount, frequency),
      dueDay,
      isPaidThisMonth: aggregates.isPaidThisMonth,
      missedMonths: aggregates.missedMonths,
      accumulatedDebt: aggregates.accumulatedDebt,
      businessShare: normalizeShare(row.business_share),
      chargeAmount: amount,
      nextChargeOn: proximoCobro({
        dueDay,
        frequency,
        anchorMonth,
        paidRecords: paidByPayment.get(id) ?? [],
      }),
      onCreditCard: row.payment_method === 'credit_card',
    };
  });
}

/**
 * Lo aportado este mes a cada meta, retiros restados. El mes, el de Miami.
 */
async function aportesDelMes(userId: string): Promise<Map<string, number>> {
  const { year, month } = diaDeHoy();
  const mes = `${year}-${String(month).padStart(2, '0')}`;
  const rows = await sql`
    SELECT goal_id, SUM(amount) AS total
      FROM finance_goal_contributions
     WHERE user_id = ${userId}
       AND TO_CHAR(created_at AT TIME ZONE ${APP_TZ}::text, 'YYYY-MM') = ${mes}
     GROUP BY goal_id
  `;
  return new Map((rows as Record<string, unknown>[]).map((r) => [String(r.goal_id), num(r.total)]));
}

// ─── Compras reales ───────────────────────────────────────────────────────────

/**
 * Gasto de super por categoría y por tienda del mes en curso.
 *
 * Mismo criterio que Stats: las categorías salen de los ítems (product_purchases
 * unidos a products) y las visitas combinan tickets formales con compras sueltas
 * sin ticket, agrupadas por sesión para no contar cada línea como una visita.
 */
/**
 * Porcentaje del super que corresponde al negocio, PONDERADO por importe.
 *
 * No es la media de los porcentajes: una compra de $500 al 100 % pesa mucho más
 * que una de $10 al 100 %. Se calcula sobre las compras del mes en curso, que es
 * el período que el plan resta.
 */
async function loadGroceryBusinessShare(userId: string): Promise<number> {
  const rows = await sql`
    SELECT
      COALESCE(SUM(amount * COALESCE(business_share, 0) / 100), 0) AS business,
      COALESCE(SUM(amount), 0) AS total
    FROM trip_kind_amounts
    WHERE user_id = ${userId} AND kind = 'grocery' AND date >= DATE_TRUNC('month', NOW())
  `;
  const r = (rows[0] ?? {}) as Record<string, unknown>;
  const total = num(r.total);
  return total > 0 ? normalizeShare((num(r.business) / total) * 100) : 0;
}

/** Lo mismo para el gasto que no es super: su propio porcentaje de negocio. */
async function loadOtherBusinessShare(userId: string): Promise<number> {
  const rows = await sql`
    SELECT
      COALESCE(SUM(amount * COALESCE(business_share, 0) / 100), 0) AS business,
      COALESCE(SUM(amount), 0) AS total
    FROM trip_kind_amounts
    WHERE user_id = ${userId} AND kind <> 'grocery' AND date >= DATE_TRUNC('month', NOW())
  `;
  const r = (rows[0] ?? {}) as Record<string, unknown>;
  const total = num(r.total);
  return total > 0 ? normalizeShare((num(r.business) / total) * 100) : 0;
}

/**
 * El gasto que NO es super, por mes, por tipo y por sitio.
 *
 * Son tickets sin productos vinculados casi siempre (nadie desglosa una cena),
 * así que todo sale de `shopping_trips.total_spent` y no hay riesgo de contar
 * dos veces: las compras sueltas de `product_purchases` sin ticket son siempre
 * de despensa y viven del otro lado.
 */
async function loadOtherSpend(userId: string): Promise<OtherSpendInsight> {
  const [monthRows, kindRows, placeRows] = await Promise.all([
    sql`
      SELECT
        TO_CHAR(DATE_TRUNC('month', date), 'YYYY-MM') AS month,
        COALESCE(SUM(amount), 0) AS total,
        COUNT(DISTINCT trip_id) AS trips
      FROM trip_kind_amounts
      WHERE user_id = ${userId} AND kind <> 'grocery'
        AND date >= DATE_TRUNC('month', NOW() - INTERVAL '5 months')
      GROUP BY DATE_TRUNC('month', date)
      ORDER BY month ASC
    `,
    sql`
      SELECT
        kind,
        COALESCE(SUM(CASE WHEN DATE_TRUNC('month', date) = DATE_TRUNC('month', NOW())
                          THEN amount ELSE 0 END), 0) AS current_month,
        COALESCE(SUM(CASE WHEN DATE_TRUNC('month', date) = DATE_TRUNC('month', NOW() - INTERVAL '1 month')
                          THEN amount ELSE 0 END), 0) AS prev_month,
        COUNT(*) FILTER (WHERE DATE_TRUNC('month', date) = DATE_TRUNC('month', NOW())) AS count
      FROM trip_kind_amounts
      WHERE user_id = ${userId} AND kind <> 'grocery'
        AND date >= DATE_TRUNC('month', NOW() - INTERVAL '1 month')
      GROUP BY kind
      ORDER BY current_month DESC
    `,
    sql`
      SELECT
        COALESCE(NULLIF(TRIM(store_name), ''), 'Sin nombre') AS name,
        COALESCE(SUM(amount), 0) AS total,
        COUNT(*) AS count
      FROM trip_kind_amounts
      WHERE user_id = ${userId} AND kind <> 'grocery'
        AND date >= DATE_TRUNC('month', NOW())
      GROUP BY COALESCE(NULLIF(TRIM(store_name), ''), 'Sin nombre')
      ORDER BY total DESC
      LIMIT 5
    `,
  ]);

  const monthlyTotals: MonthTotal[] = (monthRows as Record<string, unknown>[]).map((r) => ({
    month: String(r.month),
    total: num(r.total),
    trips: Math.trunc(num(r.trips)),
  }));

  const byKind: KindSpendInput[] = (kindRows as Record<string, unknown>[]).map((r) => ({
    kind: normalizeExpenseKind(r.kind),
    currentMonth: num(r.current_month),
    prevMonth: num(r.prev_month),
    count: Math.trunc(num(r.count)),
  }));

  const places: PlaceSpend[] = (placeRows as Record<string, unknown>[]).map((r) => ({
    name: String(r.name),
    total: num(r.total),
    count: Math.trunc(num(r.count)),
  }));

  return computeOtherSpend({ monthlyTotals, byKind, places });
}

/**
 * El gasto de super del mes, ya interpretado.
 *
 * Vive aparte porque lo leen DOS pantallas: el Plan financiero, que resta este
 * gasto de lo que queda para las metas, y Estadisticas, que enseña en que se
 * fue. Cuando `/stats` tenia su propia consulta las dos derivaban: la copia de
 * alli no traia el arreglo de las categorias en cadena vacia, y sobre todo no
 * tenia la fila de «Sin detallar», asi que enseñaba $49.90 de un mes de
 * $176.94 sin decir que faltaban $127.
 */
function groceryInsightFrom(
  budget: { history: readonly MonthTotal[]; monthlyLimit: number },
  breakdown: { categories: CategorySpendInput[]; stores: StoreSpend[] },
): GroceryInsight {
  return computeGroceryInsight({
    monthlyTotals: budget.history,
    categories: breakdown.categories,
    stores: breakdown.stores,
    limit: budget.monthlyLimit,
  });
}

/** Lo mismo, cargando por su cuenta: para quien no monta el plan entero. */
export async function loadGroceryInsight(userId: string): Promise<GroceryInsight> {
  await ensureExpenseKindSchema();
  await ensureTripSplitsSchema();
  const [budget, breakdown] = await Promise.all([
    getBudgetData(userId),
    loadGroceryBreakdown(userId),
  ]);
  return groceryInsightFrom(budget, breakdown);
}

async function loadGroceryBreakdown(userId: string): Promise<{
  categories: CategorySpendInput[];
  stores: StoreSpend[];
}> {
  const [categoryRows, storeRows] = await Promise.all([
    sql`
      SELECT
        -- NULLIF además de COALESCE: había productos con la categoría en
        -- cadena VACÍA, que COALESCE deja pasar. Se colaban en el desglose
        -- como una fila con importe y sin nombre.
        COALESCE(NULLIF(TRIM(p.category), ''), 'Sin categoría') AS category,
        SUM(CASE WHEN DATE_TRUNC('month', pp.purchased_at) = DATE_TRUNC('month', NOW())
                 THEN COALESCE(pp.total_price, pp.unit_price * pp.quantity, 0) ELSE 0 END) AS current_month,
        SUM(CASE WHEN DATE_TRUNC('month', pp.purchased_at) = DATE_TRUNC('month', NOW() - INTERVAL '1 month')
                 THEN COALESCE(pp.total_price, pp.unit_price * pp.quantity, 0) ELSE 0 END) AS prev_month
      FROM product_purchases pp
      JOIN products p ON p.id = pp.product_id
      -- Solo los ítems de tickets de SUPER: si un ticket se reclasificó a
      -- "comida fuera", sus productos dejan de contar como despensa.
      LEFT JOIN shopping_trips t ON t.id = pp.trip_id
      WHERE pp.user_id = ${userId}
        AND (pp.trip_id IS NULL OR t.kind = 'grocery')
        AND pp.purchased_at >= DATE_TRUNC('month', NOW() - INTERVAL '1 month')
      GROUP BY COALESCE(NULLIF(TRIM(p.category), ''), 'Sin categoría')
      ORDER BY current_month DESC
    `,
    sql`
      SELECT name, COUNT(*) AS trips, SUM(total) AS total_spent
      FROM (
        SELECT COALESCE(store_name, 'Sin tienda') AS name, amount AS total
        FROM trip_kind_amounts
        WHERE user_id = ${userId} AND kind = 'grocery' AND date >= DATE_TRUNC('month', NOW())
        UNION ALL
        SELECT COALESCE(store_name, 'Sin tienda') AS name,
               SUM(COALESCE(total_price, unit_price * quantity, 0)) AS total
        FROM product_purchases
        WHERE user_id = ${userId} AND trip_id IS NULL
          AND purchased_at >= DATE_TRUNC('month', NOW())
        GROUP BY COALESCE(store_name, 'Sin tienda'), purchased_at
      ) visits
      GROUP BY name
      ORDER BY total_spent DESC
      LIMIT 5
    `,
  ]);

  return {
    categories: (categoryRows as Record<string, unknown>[]).map((r) => ({
      category: String(r.category),
      currentMonth: num(r.current_month),
      prevMonth: num(r.prev_month),
    })),
    stores: (storeRows as Record<string, unknown>[]).map((r) => ({
      name: String(r.name),
      total: num(r.total_spent),
      trips: Math.trunc(num(r.trips)),
    })),
  };
}

// ─── Ensamblado ───────────────────────────────────────────────────────────────

export async function getFinancePlan(
  userId: string,
  extraMonthly = 0,
  /**
   * `conAhorro: false` para quien solo quiere las cifras del mes (el impacto
   * de una compra): el ahorro lee el historial entero y escribe la foto del
   * mes que cerró, trabajo de sobra ahí.
   */
  { conAhorro = true }: { conAhorro?: boolean } = {},
): Promise<FinancePlanPayload> {
  await ensureFinanceSchema();
  // Todo lo que sigue filtra por `kind` y lee `trip_kind_amounts`: la columna
  // y la vista tienen que existir antes.
  await ensureExpenseKindSchema();
  await ensureTripSplitsSchema();

  // El interés pendiente se cobra ANTES de leer: las metas enganchadas y las
  // cuotas salen del saldo de la deuda, y tiene que ser el mismo que enseña
  // Deudas. Si falla, el plan sigue con el saldo guardado, como hasta ahora.
  await devengarPendiente(userId).catch(() => false);

  const [
    incomeRows, goalRows, contributionRows, fixedPayments, budget, breakdown, creditosVivos,
    groceriesBusinessShare, otherSpend, otherBusinessShare, picos, abonos, aportes, datosDeAhorro,
  ] = await Promise.all([
      sql`SELECT * FROM finance_income_sources WHERE user_id = ${userId} ORDER BY created_at ASC`,
      // Con la deuda enganchada al lado: una meta que persigue una tarjeta lee
      // sus cifras DE ella, y asi abonar en Deudas mueve el plan sin tocar nada.
      //
      // Una deuda en la papelera no cuenta como enganchada: la meta se queda
      // con sus propias cifras, como cuando se borraba de verdad, y su botón
      // no abona a una tarjeta que no se ve. El enlace (`debt_id`) no se toca,
      // así que al recuperar la tarjeta la meta vuelve a seguirla sola.
      sql`
        SELECT g.*, d.original_amount AS debt_original, d.current_balance AS debt_balance,
               (g.debt_id IS NOT NULL AND d.id IS NULL) AS debt_en_papelera
          FROM finance_goals g
          LEFT JOIN debts d ON d.id = g.debt_id AND d.user_id = g.user_id AND d.status <> 'archived'
         WHERE g.user_id = ${userId}
         ORDER BY g.priority ASC, g.target_date ASC NULLS LAST, g.created_at ASC
      `,
      sql`SELECT * FROM finance_goal_contributions WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT 50`,
      loadFixedPayments(userId),
      getBudgetData(userId),
      loadGroceryBreakdown(userId),
      // Las cuotas de tarjetas y créditos son compromiso mensual: sin ellas el
      // plan repartiría entre metas un dinero que ya está comprometido.
      listCreditsForPlan(userId).catch(() => [] as CreditForPlan[]),
      loadGroceryBusinessShare(userId).catch(() => 0),
      // Comer fuera, farmacia, gasolina: gasto real que hasta ahora no restaba
      // en ningún sitio. Si esta consulta falla, el plan sigue siendo el de
      // antes en vez de caerse entero.
      loadOtherSpend(userId).catch(() => EMPTY_OTHER_SPEND),
      loadOtherBusinessShare(userId).catch(() => 0),
      // Aparte de la consulta de metas, y con su `.catch`: es un afinado del
      // objetivo, y si fallara el plan tiene que seguir como estaba.
      picosDeLasMetas(userId).catch(() => new Map<string, number>()),
      // Lo que ya salió este mes hacia tarjetas y metas. Si falla, el plan
      // cuenta solo lo que falta por pagar, como antes de existir esto.
      abonosDelMes(userId).catch(() => [] as AbonoDelMes[]),
      aportesDelMes(userId).catch(() => new Map<string, number>()),
      // Con su `.catch`, como lo demás que no es el corazón del plan.
      conAhorro ? leerAhorro(userId).catch(() => null) : Promise.resolve(null),
    ]);

  const incomes = incomeRows.map((r) => mapIncomeRow(r as Record<string, unknown>));
  const abonadoA = new Map(abonos.map((a) => [a.debtId, a.total]));
  const credits = creditosVivos.map((c) => ({ ...c, paidThisMonth: abonadoA.get(c.id) ?? 0 }));
  const vivas = new Set(credits.map((c) => c.id));
  // La enlazada a un recibo no entra: su dinero ya se restó como pago fijo.
  const settledCredits: SettledCreditInput[] = abonos
    .filter((a) => !vivas.has(a.debtId) && !a.linkedPaymentId && a.total > 0)
    .map((a) => ({ id: a.debtId, name: a.name, paidThisMonth: a.total, businessShare: a.businessShare }));
  // La fecha que cada deuda viva propone hoy, para las metas que la siguen.
  // Una deuda que no está aquí (ya pagada, o la lista falló) no propone nada
  // y su meta conserva la fecha guardada.
  const hoy = aCampoDeFecha(new Date().toISOString());
  const fechaDe = new Map(credits.map((c) => [c.id, fechaQueProponeLaDeuda(c, hoy).fecha]));
  const goals = goalRows.map((r) => {
    const row = r as Record<string, unknown>;
    const meta: FinanceGoal = {
      ...mapGoalRow(row.debt_en_papelera ? { ...row, debt_id: null } : row),
      contributedThisMonth: aportes.get(String(row.id)) ?? 0,
    };
    return goalWithDebt(
      meta,
      row.debt_original == null && row.debt_balance == null
        ? null
        : {
            originalAmount: num(row.debt_original),
            currentBalance: num(row.debt_balance),
            peakBalance: picos.get(meta.id) ?? null,
            targetDate: meta.debtId ? fechaDe.get(meta.debtId) : undefined,
          },
    );
  });
  const contributions = contributionRows.map((r) => mapContributionRow(r as Record<string, unknown>));

  // El plan resta lo que REALMENTE se gasta en super: el historial de tickets
  // manda sobre el límite declarado, que solo se usa si aún no hay compras.
  const groceries = groceryInsightFrom(budget, breakdown);

  // El mismo pago anotado en Pagos y en Deudas se restaba dos veces. Se
  // detecta con lo que ya está cargado —cero consultas extra— y solo se
  // SOSPECHA: emparejar en silencio escondería dinero real.
  const duplicateObligations = findDuplicateObligations(
    fixedPayments.map((p) => ({ id: p.id, name: p.name, amount: p.amount })),
    credits.map((c) => ({
      id: c.id,
      name: c.name,
      issuer: c.issuer,
      installment: c.installment,
      linkedPaymentId: c.linkedPaymentId,
      duplicateDismissed: c.duplicateDismissed,
    })),
  );

  const input: PlanInput = {
    incomes,
    goals,
    fixedPayments,
    credits,
    settledCredits,
    groceriesMonthly: groceries.baseline,
    groceriesSource: groceries.baselineSource,
    groceriesSpentThisMonth: groceries.spentThisMonth,
    groceriesBusinessShare,
    groceries,
    otherExpensesMonthly: otherSpend.baseline,
    otherBusinessShare,
    otherSpend,
    duplicateObligations,
    extraMonthly,
  };

  const plan = buildFinancePlan(input);
  const ahorro = datosDeAhorro
    ? await completarAhorro(userId, incomes, datosDeAhorro).catch(() => null)
    : null;

  return {
    ...plan,
    incomes,
    rawGoals: goals,
    contributions,
    groceries,
    otherSpend,
    groceriesBusinessShare,
    otherBusinessShare,
    duplicateObligations,
    history: budget.history,
    payments: fixedPayments,
    credits,
    settledCredits,
    ahorro,
  };
}

/**
 * Lo más que ha debido la deuda de cada meta enganchada, desde que la meta
 * existe: el saldo más alto que dejó ver el libro de movimientos.
 *
 * Con ello el objetivo de la meta no se encoge al abonar una tarjeta que
 * subió con consumos (ver `goalWithDebt`). Solo cuenta desde que la meta
 * existe: lo anterior ya está en la cifra con la que nació. Una meta sin
 * movimientos posteriores no sale, y su objetivo queda como siempre.
 */
async function picosDeLasMetas(userId: string): Promise<Map<string, number>> {
  const rows = await sql`
    SELECT g.id AS goal_id, MAX(GREATEST(m.balance_before, m.balance_after)) AS pico
      FROM finance_goals g
      JOIN debt_movements m ON m.debt_id = g.debt_id AND m.occurred_at >= g.created_at
     WHERE g.user_id = ${userId} AND g.debt_id IS NOT NULL
     GROUP BY g.id
  `;
  return new Map(
    (rows as Record<string, unknown>[])
      .filter((r) => r.pico != null)
      .map((r) => [String(r.goal_id), num(r.pico)]),
  );
}

// ─── Metas desde Deudas ──────────────────────────────────────────────────────

export interface MetasDesdeDeudas {
  /** Las metas nuevas, ya con las cifras que lee el Plan. */
  creadas: FinanceGoal[];
  /** Las deudas que no se convirtieron, y por qué. */
  omitidas: { debtId: string; motivo: PorQueNo }[];
}

/**
 * Una meta enganchada por cada deuda pedida: los tramos de una tarjeta, o una
 * deuda suelta. Es lo que hay detrás de «🎯 Pasar a Metas» en Deudas.
 *
 * Todo sale de la base, nada del cliente: `getDebt` devenga el interés
 * pendiente antes de proyectar, así que la meta nace con el saldo de HOY, el
 * mismo que enseña Deudas. Y al quedar enganchada (`debt_id`), el Plan vuelve
 * a leer esas cifras de la deuda cada vez: abonar la mueve sola.
 *
 * Integridad:
 * - Una deuda de otro usuario no se encuentra (`getDebt` filtra por
 *   `user_id`) y sale como `no_encontrada`: nunca se engancha una meta a una
 *   deuda ajena.
 * - Una deuda que ya persigue alguna meta no se duplica: dos metas sobre la
 *   misma deuda leerían las mismas cifras y el Plan la contaría dos veces. Se
 *   comprueba dos veces: al proponer, y otra vez DENTRO del INSERT
 *   (`WHERE NOT EXISTS`), para que un segundo toque que llegue mientras el
 *   primero se guarda no cree la copia. No es a prueba de dos peticiones
 *   exactamente simultáneas —para eso haría falta un índice único, que
 *   rompería las metas que hoy se enganchan a mano desde el formulario—; la
 *   pantalla bloquea el botón mientras guarda, que es el caso real.
 * - Se crean una a una y en orden de urgencia, cada una al final de la lista
 *   del Plan. Si la base falla a mitad, las ya creadas quedan creadas y la
 *   siguiente vez salen como `ya_en_metas`: reintentar es seguro.
 */
export async function crearMetasDesdeDeudas(
  userId: string,
  debtIds: readonly string[],
  now: Date = new Date(),
): Promise<MetasDesdeDeudas> {
  await ensureFinanceSchema();

  const encontradas = (await Promise.all(debtIds.map((id) => getDebt(userId, id, now)))).filter(
    (d): d is DebtWithProjection => d !== null,
  );
  const yaEnganchadas = await sql`
    SELECT debt_id FROM finance_goals
     WHERE user_id = ${userId} AND debt_id = ANY(${[...debtIds]}::uuid[])
  `;
  const enMetas = new Set((yaEnganchadas as Record<string, unknown>[]).map((r) => String(r.debt_id)));

  // «Hoy» en el calendario de la app: decide si un 0 % sigue vivo.
  const hoy = aCampoDeFecha(now.toISOString());
  const { metas, omitidas } = proponerMetas(debtIds, encontradas, hoy, enMetas);
  const saldoDe = new Map(encontradas.map((d) => [d.id, d]));

  const creadas: FinanceGoal[] = [];
  for (const m of metas) {
    // Casts explícitos: en un INSERT … SELECT los parámetros no heredan el
    // tipo de la columna, y Postgres los adivinaría (ver la nota de
    // inferencia de tipos de Neon: un decimal tipado como entero revienta).
    const rows = await sql`
      INSERT INTO finance_goals
        (id, user_id, name, emoji, kind, target_amount, saved_amount, target_date,
         priority, monthly_override, status, note, debt_id, date_follows_debt, created_at, updated_at)
      SELECT
        ${randomUUID()}::uuid, ${userId}::uuid, ${m.name}::text, ${m.emoji}::text, 'debt',
        ${m.targetAmount}::numeric, ${m.savedAmount}::numeric, ${m.targetDate}::date,
        (SELECT COALESCE(MAX(priority), 0) + 1 FROM finance_goals WHERE user_id = ${userId}::uuid),
        -- La fecha la propuso la deuda: que la siga (un abono la acerca).
        NULL, 'active', ${m.note}::text, ${m.debtId}::uuid, true, NOW(), NOW()
      WHERE NOT EXISTS (
        SELECT 1 FROM finance_goals WHERE user_id = ${userId}::uuid AND debt_id = ${m.debtId}::uuid
      )
      RETURNING *
    `;
    if (rows.length === 0) {
      omitidas.push({ debtId: m.debtId, motivo: 'ya_en_metas' });
      continue;
    }
    const deuda = saldoDe.get(m.debtId);
    creadas.push(
      goalWithDebt(
        mapGoalRow(rows[0] as Record<string, unknown>),
        deuda ? { originalAmount: deuda.originalAmount, currentBalance: deuda.currentBalance } : null,
      ),
    );
  }

  return { creadas, omitidas };
}
