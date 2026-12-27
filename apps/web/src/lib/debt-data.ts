/**
 * debt-data.ts — capa de datos de Deudas y Créditos.
 *
 * Regla de integridad: **el saldo NO se edita, se deriva**. Cada evento (un
 * consumo, un abono, el interés del mes, una comisión) es una fila inmutable en
 * `debt_movements`, y `debts.current_balance` es solo una caché que se recalcula
 * sumando el libro mayor después de cada escritura. El saldo no se escribe
 * NUNCA a mano: se corrige tocando el movimiento que lo explica —añadiendo uno,
 * borrándolo o editándolo—, y por eso la cifra nunca puede desincronizarse de
 * su historia.
 *
 * Aquí decía que un movimiento era inmutable y que corregir era borrar y volver
 * a crear. No era cierto ni siquiera entonces: la papelera existía. Y esa
 * vuelta pierde la fecha original y deja la deuda descuadrada en el hueco entre
 * las dos acciones. Ver `updateMovement`.
 *
 * La aritmética vive en debt-engine.ts (pura y probada); aquí solo hay SQL,
 * validación y orquestación.
 */
import { sql } from './db';
import { statementAccruals, statementCuts } from './debt-cycles';
import {
  accrualCycles,
  buildDebtAdvice,
  buildPortfolio,
  allocatePayment,
  frenchInstallment,
  isDebtOverdue,
  projectDebt,
  promoTerms,
  promoVigente,
  round2,
  safeAmount,
  toDateKey,
  toDebtInput,
  toMonthlyRate,
  toPeriodKey,
  type DebtAdvice,
  type DebtKind,
  type DebtPortfolio,
  type DebtProjection,
  type DebtStatus,
  type MovementKind,
  type PayoffStrategy,
  type PortfolioDebt,
  type RatePeriod,
} from './debt-engine';
import { normalizeShare } from './expense-scope';
import { allocateCardPayment, ultimosDeLaTarjeta, type CardAllocation } from './card-payment';
import { agrupacionesAutomaticas } from './tarjetas-auto';
import { APP_TZ, diaDeHoy } from './app-time';
import { minimosDelBanco } from './plan-tarjetas';
import type { DeudaEnPapelera } from './papelera-deudas';
import { ajustesDeCuadre, diaDeVencimiento, diaDelEstado, momentoDelCuadre, nombreDeSaldoNuevo, saldosAlCierre } from './cuadre-tarjeta';
import {
  camposDelMinimo,
  claveDeCuenta,
  condicionesDeLaCuenta,
  type CondicionesDeCredito,
  type CondicionesValidas,
  type Plantilla,
  type ReglaDelAbono,
  type ReglaDelMinimo,
  type TipoDePromo,
} from './condiciones-credito';

// ─── Tipos expuestos ──────────────────────────────────────────────────────────

export interface Debt {
  id: string;
  userId: string;
  name: string;
  kind: DebtKind;
  issuer: string | null;
  accountLast4: string | null;
  currency: string;
  /** Lo que se debía al dar de alta la deuda. */
  originalAmount: number;
  /** Saldo actual, derivado del libro mayor. */
  currentBalance: number;
  rate: number;
  ratePeriod: RatePeriod;
  strategy: PayoffStrategy;
  termMonths: number | null;
  /** Fecha límite YYYY-MM-DD de la estrategia `by_date`. */
  payoffDate: string | null;
  customPayment: number | null;
  minPercent: number | null;
  minFloor: number | null;
  /**
   * El mínimo del emisor SUMA el interés del ciclo en vez de compararlo.
   *
   * Bank of America cobra 1 % del saldo + intereses + comisiones, truncado al
   * dólar y con piso de $35; el modelo de «el mayor entre el % y el interés»
   * se queda corto en decenas de dólares. Apagado por defecto: encenderlo
   * cambia la cuota y el plazo, y eso lo decide quien tiene el estado de
   * cuenta delante. Ver `additiveMinimumPayment`.
   */
  minIncludesInterest: boolean;
  extraMonthly: number;
  /** 0-100: qué parte de este crédito corresponde al negocio. */
  businessShare: number;
  /**
   * Pago mensual que YA cobra esta cuota, si el usuario lo enlazó.
   *
   * La cuota del coche vive a la vez en Pagos (recordatorio, día de cobro) y
   * en Deudas (saldo, interés, amortización). Las dos hacen falta, pero el
   * dinero sale una sola vez: con el enlace puesto, el plan deja de restar la
   * cuota porque el recibo ya la cubre. Ver duplicate-obligations.ts.
   */
  linkedPaymentId: string | null;
  /** El usuario revisó el posible duplicado y dijo que son cosas distintas. */
  duplicateDismissed: boolean;
  /**
   * Fin de una promocion al 0 %, YYYY-MM-DD.
   *
   * Con esto puesto, la deuda deja de ser «gratis» y pasa a ser gratis HASTA
   * esa fecha. Ver debt-promo.ts.
   */
  promoEndsOn: string | null;
  /** Tasa que empieza a correr cuando la promocion caduca. */
  rateAfterPromo: number | null;
  /**
   * `diferido`: el interés corre por debajo y, si al acabar queda saldo, lo
   * cobran entero desde el primer día (tarjetas de tienda). Ver
   * condiciones-credito.ts.
   */
  promoKind: TipoDePromo;
  /** El «interés diferido acumulado» que imprime el estado; null = estimarlo. */
  deferredInterest: number | null;
  /**
   * La tarjeta a la que pertenece este tramo, o null si va suelta.
   *
   * Una tarjeta con compras al 23.74 % y dos adelantos al 0 % son TRES saldos
   * con tres tasas, pero un solo mínimo y un solo pago. Cada tramo es una deuda
   * —con su tasa, su promoción y su libro mayor— y las que comparten este valor
   * son la misma tarjeta, que sabe repartir un abono como el banco. Ver
   * card-payment.ts.
   */
  cardGroup: string | null;
  /** Dias del ciclo de facturacion del estado de cuenta (normalmente 30 o 31). */
  cycleDays: number | null;
  /** Dia del mes en que cierra el estado de cuenta. */
  statementDay: number | null;
  creditLimit: number | null;
  dueDay: number;
  openedAt: string;
  lastAccrualAt: string;
  status: DebtStatus;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DebtMovement {
  id: string;
  debtId: string;
  kind: MovementKind;
  amount: number;
  interestPart: number;
  principalPart: number;
  feesPart: number;
  balanceBefore: number;
  balanceAfter: number;
  paymentMethod: string | null;
  periodKey: string | null;
  note: string | null;
  occurredAt: string;
}

/** Cuánto del saldo es capital, cuánto interés pendiente y cuánto comisiones. */
export interface DebtBreakdown {
  principalOwed: number;
  interestOwed: number;
  feesOwed: number;
  /** Total abonado históricamente. */
  totalPaid: number;
  /** De todo lo abonado, cuánto se fue en intereses. */
  totalInterestPaid: number;
  /** De todo lo abonado, cuánto bajó realmente la deuda. */
  totalPrincipalPaid: number;
  /** % del capital original ya liquidado (0–100). */
  progress: number;
}

export interface DebtWithProjection extends Debt {
  projection: DebtProjection;
  breakdown: DebtBreakdown;
  advice: DebtAdvice[];
  /**
   * Días hasta el PRÓXIMO día de pago.
   *
   * Nunca es negativo: pasado el día, rueda al mes siguiente. Por eso «esta
   * deuda está atrasada» no se puede leer de aquí — se lee de `isOverdue`.
   */
  daysUntilDue: number;
  /**
   * El día de pago ya pasó este mes y no hay ningún abono registrado.
   *
   * Es el equivalente al `isPaidThisMonth` de Pagos, derivado del libro mayor.
   * Se calcula y no se guarda: un estado guardado se queda viejo el día 1.
   */
  isOverdue: boolean;
  /** % de la línea usada — solo tarjetas con cupo declarado. */
  utilization: number | null;
}

export interface CreateDebtInput {
  name: string;
  kind?: DebtKind;
  issuer?: string | null;
  accountLast4?: string | null;
  currency?: string;
  balance: number;
  rate: number;
  ratePeriod?: RatePeriod;
  strategy?: PayoffStrategy;
  termMonths?: number | null;
  payoffDate?: string | null;
  customPayment?: number | null;
  minPercent?: number | null;
  minFloor?: number | null;
  minIncludesInterest?: boolean;
  extraMonthly?: number;
  businessShare?: number;
  promoEndsOn?: string | null;
  rateAfterPromo?: number | null;
  cycleDays?: number | null;
  statementDay?: number | null;
  creditLimit?: number | null;
  dueDay?: number;
  note?: string | null;
}

export type UpdateDebtInput = Partial<Omit<CreateDebtInput, 'balance'>> & {
  status?: DebtStatus;
  /** null desenlaza; un id apunta al recibo de Pagos que cobra esta cuota. */
  linkedPaymentId?: string | null;
  /** true = «no son el mismo pago», y la app deja de preguntarlo. */
  duplicateDismissed?: boolean;
};

// ─── Esquema ──────────────────────────────────────────────────────────────────

let debtSchemaEnsured = false;

/**
 * Crea las tablas si faltan. Idempotente y cacheado por arranque en frío, igual
 * que el resto de `ensure*Schema` de la app.
 */
export async function ensureDebtSchema(): Promise<void> {
  if (debtSchemaEnsured) return;

  await sql`
    CREATE TABLE IF NOT EXISTS debts (
      id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id         UUID          NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      name            VARCHAR(160)  NOT NULL,
      kind            VARCHAR(20)   NOT NULL DEFAULT 'credit_card',
      issuer          VARCHAR(100),
      account_last4   VARCHAR(4),
      currency        VARCHAR(10)   NOT NULL DEFAULT 'USD',
      original_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
      current_balance DECIMAL(12,2) NOT NULL DEFAULT 0,
      rate            DECIMAL(9,4)  NOT NULL DEFAULT 0,
      rate_period     VARCHAR(20)   NOT NULL DEFAULT 'monthly',
      strategy        VARCHAR(20)   NOT NULL DEFAULT 'fixed_installment',
      term_months     SMALLINT,
      custom_payment  DECIMAL(12,2),
      min_percent     DECIMAL(5,2),
      min_floor       DECIMAL(12,2),
      extra_monthly   DECIMAL(12,2) NOT NULL DEFAULT 0,
      credit_limit    DECIMAL(12,2),
      due_day         SMALLINT      NOT NULL DEFAULT 1,
      last_accrual_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
      opened_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
      status          VARCHAR(12)   NOT NULL DEFAULT 'active',
      note            TEXT,
      created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
      updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS debt_movements (
      id             UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
      debt_id        UUID          NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
      user_id        UUID          NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      kind           VARCHAR(20)   NOT NULL,
      amount         DECIMAL(12,2) NOT NULL,
      interest_part  DECIMAL(12,2) NOT NULL DEFAULT 0,
      principal_part DECIMAL(12,2) NOT NULL DEFAULT 0,
      fees_part      DECIMAL(12,2) NOT NULL DEFAULT 0,
      balance_before DECIMAL(12,2) NOT NULL DEFAULT 0,
      balance_after  DECIMAL(12,2) NOT NULL DEFAULT 0,
      payment_method VARCHAR(20),
      period_key     VARCHAR(7),
      note           TEXT,
      occurred_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
      created_at     TIMESTAMPTZ   NOT NULL DEFAULT now()
    )
  `;

  // Un crédito también puede ser del negocio (préstamo comercial, tarjeta de
  // la empresa). Mismo criterio que el resto de gastos: un solo número 0–100.
  await sql`ALTER TABLE debts ADD COLUMN IF NOT EXISTS business_share DECIMAL(5,2) NOT NULL DEFAULT 0`;
  // Promociones al 0 % que CADUCAN. Sin estos dos campos la app trataba un
  // saldo promocional como gratis para siempre y callaba la fecha limite.
  await sql`ALTER TABLE debts ADD COLUMN IF NOT EXISTS promo_ends_on DATE`;
  await sql`ALTER TABLE debts ADD COLUMN IF NOT EXISTS rate_after_promo DECIMAL(9,4)`;
  // Datos del estado de cuenta, para que las cifras cuadren con el banco:
  // dias del ciclo (el interes se cobra por dia, no por doceavo) y el dia en
  // que cierra el estado.
  await sql`ALTER TABLE debts ADD COLUMN IF NOT EXISTS cycle_days SMALLINT`;
  await sql`
    ALTER TABLE debts ADD COLUMN IF NOT EXISTS min_includes_interest BOOLEAN NOT NULL DEFAULT false
  `;
  await sql`ALTER TABLE debts ADD COLUMN IF NOT EXISTS statement_day SMALLINT`;
  // Fecha tope de la estrategia `by_date`: la tarjeta que hay que liquidar
  // antes de que empiecen a cobrar intereses.
  await sql`ALTER TABLE debts ADD COLUMN IF NOT EXISTS payoff_date DATE`;
  // Enlace con el recibo de Pagos que cobra esta misma cuota. NULL = sin
  // enlazar, que es como se comportaba la app antes: nada se empareja solo.
  //
  // Sin FK a monthly_payments a propósito: si el usuario borra el recibo, el
  // enlace queda huérfano y el plan vuelve a contar la cuota —que es lo
  // correcto, porque ese dinero vuelve a salir por ahí—. Una FK con CASCADE
  // haría lo mismo, pero una con RESTRICT impediría borrar el recibo.
  await sql`ALTER TABLE debts ADD COLUMN IF NOT EXISTS linked_payment_id UUID`;
  await sql`ALTER TABLE debts ADD COLUMN IF NOT EXISTS duplicate_dismissed BOOLEAN NOT NULL DEFAULT false`;
  // Los tramos de una misma tarjeta (compras, adelantos al 0 %) comparten este
  // valor. Es el id de la deuda que formó la tarjeta; no hace falta otra tabla.
  await sql`ALTER TABLE debts ADD COLUMN IF NOT EXISTS card_group UUID`;
  // El usuario separó este tramo de su tarjeta a mano: la unión automática por
  // número de tarjeta (tarjetas-auto.ts) no lo vuelve a juntar.
  await sql`ALTER TABLE debts ADD COLUMN IF NOT EXISTS card_group_manual BOOLEAN NOT NULL DEFAULT false`;
  // El tipo de promoción de cada tramo: un 0 % de verdad o interés diferido.
  // Por tramo y no por tarjeta porque una misma tarjeta puede tener los dos.
  await sql`ALTER TABLE debts ADD COLUMN IF NOT EXISTS promo_kind VARCHAR(10) NOT NULL DEFAULT 'cero'`;
  await sql`ALTER TABLE debts ADD COLUMN IF NOT EXISTS deferred_interest DECIMAL(12,2)`;
  // Cuándo se mandó a la papelera. Borrar ya no elimina la fila: el 7 nov 2026
  // el dueño borró sus tarjetas desde el Plan creyendo que quitaba las metas, y
  // con el DELETE se fueron también sus abonos (ON DELETE CASCADE), sin vuelta
  // atrás. Ahora borrar = `status = 'archived'` + esta fecha, y nada más.
  // La fecha además marca el GESTO: los tramos de una tarjeta borrada entera
  // comparten el mismo valor (now() es el de la transacción), y recuperar trae
  // de vuelta exactamente ese gesto, no tramos que se borraron otro día.
  await sql`ALTER TABLE debts ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`;
  // Las reglas del contrato de cada cuenta (condiciones-credito.ts): cómo se
  // calcula el mínimo, a dónde va un abono y qué cuesta pagar tarde. La clave
  // es la tarjeta (card_group) o la deuda suelta (su id), sin FK: un grupo no
  // es una fila. Sin fila, la cuenta usa las de por defecto, que son las que
  // la app suponía antes de que esto existiera.
  await sql`
    CREATE TABLE IF NOT EXISTS credit_terms (
      user_id       UUID          NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      account_key   UUID          NOT NULL,
      preset        VARCHAR(12)   NOT NULL,
      min_rule      VARCHAR(8)    NOT NULL,
      min_percent   DECIMAL(5,2)  NOT NULL DEFAULT 0,
      min_floor     DECIMAL(12,2) NOT NULL DEFAULT 0,
      min_fixed     DECIMAL(12,2),
      payment_rule  VARCHAR(16)   NOT NULL,
      late_fee      DECIMAL(10,2),
      penalty_apr   DECIMAL(6,3),
      updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, account_key)
    )
  `;
  // El último estado de cuenta de cada tarjeta: el mínimo que pide el banco y
  // cuándo vence. El abono lo propone solo y la tarjeta dice si ya se cubrió.
  await sql`
    CREATE TABLE IF NOT EXISTS card_statements (
      card_group    UUID          NOT NULL,
      user_id       UUID          NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      closing_date  DATE          NOT NULL,
      minimum_due   DECIMAL(12,2) NOT NULL,
      due_date      DATE,
      new_balance   DECIMAL(12,2),
      created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
      PRIMARY KEY (card_group, closing_date)
    )
  `;
  // El interés que cobró el banco en ese estado, aparte del mínimo: el dueño
  // leyó el mínimo como si fuera interés porque la app solo guardaba uno.
  await sql`ALTER TABLE card_statements ADD COLUMN IF NOT EXISTS interest_charged DECIMAL(12,2)`;
  // Las notificaciones de «se acaba el 0 %» ya mandadas. La clave lleva la
  // fecha de fin: si el banco alarga la promoción, los avisos vuelven a salir.
  // Es lo que deja al cron correr a diario sin repetir ninguno (debt-promo.ts).
  await sql`
    CREATE TABLE IF NOT EXISTS debt_promo_alerts (
      debt_id        UUID        NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
      promo_ends_on  DATE        NOT NULL,
      hito           VARCHAR(8)  NOT NULL,
      sent_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (debt_id, promo_ends_on, hito)
    )
  `;

  await sql`CREATE INDEX IF NOT EXISTS idx_debts_user ON debts (user_id, status)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_debt_movements ON debt_movements (debt_id, occurred_at DESC)`;
  // Un solo apunte de interés por deuda y mes: la idempotencia del devengo.
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_debt_interest_period
      ON debt_movements (debt_id, period_key) WHERE kind = 'interest'
  `;

  debtSchemaEnsured = true;
}

// ─── Conversores ──────────────────────────────────────────────────────────────

function num(value: unknown, fallback = 0): number {
  if (value == null) return fallback;
  const n = typeof value === 'number' ? value : Number.parseFloat(String(value));
  return Number.isFinite(n) ? n : fallback;
}

function numOrNull(value: unknown): number | null {
  if (value == null) return null;
  const n = typeof value === 'number' ? value : Number.parseFloat(String(value));
  return Number.isFinite(n) ? n : null;
}

/**
 * Las columnas DATE llegan como Date o "YYYY-MM-DD…"; siempre salen YYYY-MM-DD.
 * Se usa UTC a propósito: una fecha sin hora no debe correrse un día según la
 * zona horaria de quien la lea.
 */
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

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const d = new Date(String(value ?? ''));
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function mapDebt(row: Record<string, unknown>): Debt {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    name: String(row.name ?? ''),
    kind: (row.kind as DebtKind) ?? 'other',
    issuer: (row.issuer as string | null) ?? null,
    accountLast4: (row.account_last4 as string | null) ?? null,
    currency: String(row.currency ?? 'USD'),
    originalAmount: num(row.original_amount),
    currentBalance: num(row.current_balance),
    rate: num(row.rate),
    ratePeriod: (row.rate_period as RatePeriod) ?? 'monthly',
    strategy: (row.strategy as PayoffStrategy) ?? 'fixed_installment',
    termMonths: numOrNull(row.term_months),
    payoffDate: dateKey(row.payoff_date),
    customPayment: numOrNull(row.custom_payment),
    minPercent: numOrNull(row.min_percent),
    minFloor: numOrNull(row.min_floor),
    minIncludesInterest: row.min_includes_interest === true,
    extraMonthly: num(row.extra_monthly),
    businessShare: normalizeShare(row.business_share),
    linkedPaymentId: (row.linked_payment_id as string | null) ?? null,
    duplicateDismissed: Boolean(row.duplicate_dismissed),
    promoEndsOn: dateKey(row.promo_ends_on),
    rateAfterPromo: numOrNull(row.rate_after_promo),
    promoKind: row.promo_kind === 'diferido' ? 'diferido' : 'cero',
    deferredInterest: numOrNull(row.deferred_interest),
    cardGroup: (row.card_group as string | null) ?? null,
    cycleDays: numOrNull(row.cycle_days),
    statementDay: numOrNull(row.statement_day),
    creditLimit: numOrNull(row.credit_limit),
    dueDay: Math.trunc(num(row.due_day, 1)),
    openedAt: iso(row.opened_at),
    lastAccrualAt: iso(row.last_accrual_at),
    status: (row.status as DebtStatus) ?? 'active',
    note: (row.note as string | null) ?? null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapMovement(row: Record<string, unknown>): DebtMovement {
  return {
    id: String(row.id),
    debtId: String(row.debt_id),
    kind: (row.kind as MovementKind) ?? 'adjustment',
    amount: num(row.amount),
    interestPart: num(row.interest_part),
    principalPart: num(row.principal_part),
    feesPart: num(row.fees_part),
    balanceBefore: num(row.balance_before),
    balanceAfter: num(row.balance_after),
    paymentMethod: (row.payment_method as string | null) ?? null,
    periodKey: (row.period_key as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    occurredAt: iso(row.occurred_at),
  };
}

// ─── Saldo derivado del libro mayor ───────────────────────────────────────────

interface LedgerTotals {
  balance: number;
  interestOwed: number;
  feesOwed: number;
  totalPaid: number;
  totalInterestPaid: number;
  totalPrincipalPaid: number;
  /** Abonado en el mes en curso: lo que distingue «al día» de «atrasada». */
  paidThisMonth: number;
}

/**
 * Suma el libro mayor. Es la ÚNICA fuente de verdad del saldo:
 * cargos, intereses y comisiones suman; los abonos restan; los ajustes van con
 * su propio signo.
 */
async function ledgerTotals(debtId: string): Promise<LedgerTotals> {
  const rows = await sql`
    SELECT
      COALESCE(SUM(CASE WHEN kind = 'payment' THEN -amount ELSE amount END), 0) AS balance,
      COALESCE(SUM(CASE WHEN kind = 'interest' THEN amount ELSE 0 END), 0)
        - COALESCE(SUM(CASE WHEN kind = 'payment' THEN interest_part ELSE 0 END), 0) AS interest_owed,
      COALESCE(SUM(CASE WHEN kind = 'fee' THEN amount ELSE 0 END), 0)
        - COALESCE(SUM(CASE WHEN kind = 'payment' THEN fees_part ELSE 0 END), 0) AS fees_owed,
      COALESCE(SUM(CASE WHEN kind = 'payment' THEN amount ELSE 0 END), 0) AS total_paid,
      COALESCE(SUM(CASE WHEN kind = 'payment' AND occurred_at >= DATE_TRUNC('month', NOW())
                        THEN amount ELSE 0 END), 0) AS paid_this_month,
      COALESCE(SUM(CASE WHEN kind = 'payment' THEN interest_part ELSE 0 END), 0) AS total_interest_paid,
      COALESCE(SUM(CASE WHEN kind = 'payment' THEN principal_part ELSE 0 END), 0) AS total_principal_paid
    FROM debt_movements WHERE debt_id = ${debtId}
  `;
  const r = (rows[0] ?? {}) as Record<string, unknown>;
  return {
    balance: round2(Math.max(0, num(r.balance))),
    interestOwed: round2(Math.max(0, num(r.interest_owed))),
    feesOwed: round2(Math.max(0, num(r.fees_owed))),
    totalPaid: round2(num(r.total_paid)),
    paidThisMonth: round2(Math.max(0, num(r.paid_this_month))),
    totalInterestPaid: round2(num(r.total_interest_paid)),
    totalPrincipalPaid: round2(num(r.total_principal_paid)),
  };
}

/**
 * Recalcula la caché del saldo y marca la deuda como liquidada cuando llega a
 * cero. Nunca reactiva una deuda archivada: ese estado lo decide el usuario.
 */
async function recomputeBalance(debtId: string): Promise<LedgerTotals> {
  const totals = await ledgerTotals(debtId);
  // El estado se decide en JS, no dentro de un CASE en SQL: al escribir
  // `WHEN $n <= 0` Postgres infería el parámetro como INTEGER (por el literal 0)
  // y rechazaba cualquier saldo con centavos — "invalid input syntax for type
  // integer: 899.53". Sacar la comparación del SQL evita la inferencia y además
  // deja la regla a la vista.
  const nextStatus: DebtStatus = totals.balance <= 0 ? 'paid_off' : 'active';
  await sql`
    UPDATE debts SET
      current_balance = ${totals.balance},
      status = CASE WHEN status = 'archived' THEN 'archived' ELSE ${nextStatus} END,
      updated_at = now()
    WHERE id = ${debtId}
  `;
  return totals;
}

// ─── Devengo de intereses ─────────────────────────────────────────────────────

/**
 * Cobra el interés de los ciclos mensuales cerrados desde el último devengo.
 *
 * Se ejecuta perezosamente al leer, no por cron: así el saldo que ve el usuario
 * siempre está al día sin depender de un proceso externo. Es seguro repetirlo —
 * el índice único por (deuda, mes) descarta los duplicados en la base, así que
 * ni los reintentos ni dos pestañas abiertas cobran dos veces el mismo mes.
 */
async function accrueDueInterest(debt: Debt, now: Date = new Date()): Promise<boolean> {
  if (debt.status !== 'active' || debt.currentBalance <= 0) return false;

  const monthlyRate = toMonthlyRate(debt.rate, debt.ratePeriod);
  // La tasa de después es anual siempre, sea cual sea `rate_period`: ver
  // `monthlyRateAfterPromo`.
  const promo = promoTerms(debt);
  // Sin tasa no hay nada que cobrar… salvo una promoción que ya caducó. Aquí
  // salía siempre con `rate = 0`, así que un 0 % caducado no cobraba NUNCA,
  // mientras el banco cobra la tasa de después desde el día siguiente al fin.
  // Con la promoción aún viva sí se sale sin leer el libro: es lo que pasa en
  // cada lectura de una deuda al 0 %.
  const caducada = promo !== null && !promoVigente(promo.endsOn, toDateKey(now));
  if (monthlyRate <= 0 && !(caducada && promo.monthlyRateAfter > 0)) return false;

  // Con día de corte declarado, el interés se cobra como lo cobra el banco.
  if (debt.statementDay != null && debt.statementDay >= 1) {
    return accrueByStatement(debt, monthlyRate, now, promo);
  }

  const cycles = accrualCycles({
    balance: debt.currentBalance,
    monthlyRate,
    from: new Date(debt.lastAccrualAt),
    to: now,
    promo,
  });
  if (cycles.length === 0) return false;

  for (const cycle of cycles) {
    await sql`
      INSERT INTO debt_movements
        (debt_id, user_id, kind, amount, interest_part, balance_before, balance_after, period_key, note, occurred_at)
      VALUES (
        ${debt.id}, ${debt.userId}, 'interest', ${cycle.interest}, ${cycle.interest},
        ${cycle.openingBalance}, ${cycle.closingBalance}, ${cycle.periodKey},
        ${`Interés del ciclo ${cycle.periodKey}`}, ${cycle.closedAt.toISOString()}
      )
      ON CONFLICT DO NOTHING
    `;
  }

  const lastClosed = cycles.at(-1)!.closedAt.toISOString();
  await sql`
    UPDATE debts SET last_accrual_at = ${lastClosed}, updated_at = now()
    WHERE id = ${debt.id} AND last_accrual_at < ${lastClosed}
  `;
  await recomputeBalance(debt.id);
  return true;
}

/**
 * Devengo con el ciclo de la tarjeta: corte, días reales y saldo promedio.
 *
 * El camino de siempre cobra en el aniversario del alta un doceavo de la tasa
 * anual sobre el saldo del momento. Ninguna de las tres cosas es lo que hace
 * un banco con una tarjeta: cierra el día de corte, cobra tasa diaria por los
 * días del ciclo y la aplica al saldo promedio diario. Ver `statementAccruals`.
 *
 * **La clave del apunte sigue siendo el MES del cierre** (`YYYY-MM`), la misma
 * que usaba el camino viejo. Es deliberado: el índice único
 * `uq_debt_interest_period` es por (deuda, período), así que un mes ya cobrado
 * —por el devengo anterior o por un reintento— no se puede cobrar dos veces.
 * Los intereses ya asentados se quedan donde están; esto solo cambia los
 * ciclos que aún no han cerrado.
 */
async function accrueByStatement(
  debt: Debt,
  monthlyRate: number,
  now: Date,
  promo: { endsOn: string; monthlyRateAfter: number } | null,
): Promise<boolean> {
  const desde = new Date(debt.lastAccrualAt);
  const statementDay = debt.statementDay as number;

  // Barato primero: si no ha cerrado ningún corte, no se toca el libro.
  const cortes = statementCuts(desde, now, statementDay);
  if (cortes.length === 0) return false;

  const rows = await sql`
    SELECT * FROM debt_movements
    WHERE debt_id = ${debt.id}
    ORDER BY occurred_at ASC, created_at ASC
  `;
  const movimientos = rows.map((r) => mapMovement(r as Record<string, unknown>));

  const ciclos = statementAccruals(movimientos, {
    statementDay,
    // El devengo diario del banco va sobre la anual NOMINAL, no sobre la
    // efectiva: es la misma conversión que usa la proyección.
    annualRate: monthlyRate * 12 * 100,
    from: desde,
    to: now,
    currentBalance: debt.currentBalance,
    // Los días del ciclo posteriores al fin de la promoción cobran la de después.
    promo: promo ? { endsOn: promo.endsOn, annualRateAfter: promo.monthlyRateAfter * 12 * 100 } : null,
  });
  if (ciclos.length === 0) return false;

  for (const ciclo of ciclos) {
    await sql`
      INSERT INTO debt_movements
        (debt_id, user_id, kind, amount, interest_part, balance_before, balance_after, period_key, note, occurred_at)
      VALUES (
        ${debt.id}, ${debt.userId}, 'interest', ${ciclo.interest}, ${ciclo.interest},
        ${ciclo.openingBalance}, ${ciclo.closingBalance}, ${ciclo.periodKey},
        ${`Interés del ciclo ${ciclo.period.label}`}, ${ciclo.period.end.toISOString()}
      )
      ON CONFLICT DO NOTHING
    `;
  }

  const ultimo = cortes[cortes.length - 1].toISOString();
  await sql`
    UPDATE debts SET last_accrual_at = ${ultimo}, updated_at = now()
    WHERE id = ${debt.id} AND last_accrual_at < ${ultimo}
  `;
  await recomputeBalance(debt.id);
  // El interés entra FECHADO EN EL CORTE, así que puede caer por detrás de
  // movimientos ya asentados y dejar sus fotos del saldo mintiendo. Reescribir
  // el libro en orden es lo que mantiene el «Saldo anterior» del historial
  // cuadrado con el papel del banco.
  await resnapshotLedger(debt.id);
  return true;
}

// ─── Proyección + desglose ────────────────────────────────────────────────────

const MS_PER_DAY = 86_400_000;

/** Días hasta el próximo día de corte, con el mismo criterio que Pagos. */
function daysUntilDueDay(dueDay: number, now: Date): number {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysThisMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  let due = new Date(now.getFullYear(), now.getMonth(), Math.min(dueDay, daysThisMonth));
  if (due.getTime() < today.getTime()) {
    const daysNext = new Date(now.getFullYear(), now.getMonth() + 2, 0).getDate();
    due = new Date(now.getFullYear(), now.getMonth() + 1, Math.min(dueDay, daysNext));
  }
  return Math.round((due.getTime() - today.getTime()) / MS_PER_DAY);
}

function decorate(debt: Debt, totals: LedgerTotals, now: Date): DebtWithProjection {
  // Sin los términos completos la hoja proyecta con una tasa constante y
  // eterna: la promo no caducaría nunca y el interés del mes no cuadraría con
  // el estado de cuenta. Ver toDebtInput.
  const projection = projectDebt(toDebtInput(debt, now));

  const principalOwed = round2(Math.max(0, debt.currentBalance - totals.interestOwed - totals.feesOwed));
  const reference = debt.originalAmount > 0 ? debt.originalAmount : totals.totalPrincipalPaid + principalOwed;
  const progress = reference > 0 ? round2(Math.min(100, (totals.totalPrincipalPaid / reference) * 100)) : 0;

  return {
    ...debt,
    projection,
    breakdown: {
      principalOwed,
      interestOwed: totals.interestOwed,
      feesOwed: totals.feesOwed,
      totalPaid: totals.totalPaid,
      totalInterestPaid: totals.totalInterestPaid,
      totalPrincipalPaid: totals.totalPrincipalPaid,
      progress,
    },
    advice: buildDebtAdvice(
      { name: debt.name, balance: debt.currentBalance, currency: debt.currency },
      projection,
    ),
    daysUntilDue: daysUntilDueDay(debt.dueDay, now),
    isOverdue: isDebtOverdue(debt, totals.paidThisMonth, now),
    utilization:
      debt.creditLimit && debt.creditLimit > 0
        ? round2(Math.min(999, (debt.currentBalance / debt.creditLimit) * 100))
        : null,
  };
}

// ─── Lectura ──────────────────────────────────────────────────────────────────

/** El último estado de cuenta de una tarjeta y lo pagado desde su cierre. */
export interface CardStatementInfo {
  cardGroup: string;
  /** YYYY-MM-DD */
  closingDate: string;
  minimumDue: number;
  /** YYYY-MM-DD */
  dueDate: string | null;
  newBalance: number | null;
  /** El interés que cobró ese estado; null si no se copió. */
  interestCharged?: number | null;
  /** Abonos a la tarjeta (todos sus tramos) desde el día siguiente al cierre. */
  paidSinceClosing: number;
}

export interface DebtsSnapshot {
  debts: DebtWithProjection[];
  portfolio: DebtPortfolio;
  /** Por tarjeta (card_group). Opcional: las pantallas viejas no lo traen. */
  cardStatements?: Record<string, CardStatementInfo>;
  /**
   * Las condiciones del banco de cada cuenta, por `claveDeCuenta`: siempre
   * presentes, guardadas o por defecto. Opcional por la misma razón.
   */
  creditTerms?: Record<string, CondicionesDeCredito>;
  /**
   * Las deudas que ya persigue alguna meta del Plan. Con esto, «🎯 Pasar a
   * Metas» dice «Ya está en Metas» en vez de ofrecer una copia. Opcional por
   * la misma razón que los dos de arriba.
   */
  enMetas?: string[];
  /**
   * Las deudas borradas, para poder recuperarlas. Opcional por la misma razón
   * que los de arriba, y porque si su consulta falla la pantalla sigue.
   */
  papelera?: DeudaEnPapelera[];
}

function mapCondiciones(r: Record<string, unknown>): CondicionesDeCredito {
  const regla = String(r.min_rule) as ReglaDelMinimo;
  return {
    plantilla: String(r.preset) as Plantilla,
    minimo: {
      regla,
      porcentaje: num(r.min_percent),
      piso: num(r.min_floor),
      fijo: regla === 'fijo' ? numOrNull(r.min_fixed) : null,
    },
    abono: String(r.payment_rule) as ReglaDelAbono,
    atraso: { cargo: numOrNull(r.late_fee), tasaPenal: numOrNull(r.penalty_apr) },
  };
}

/**
 * Las condiciones de cada cuenta del usuario, guardadas o por defecto.
 *
 * Una fila se busca por la clave de la cuenta y, si no está, por el id de
 * cualquiera de sus tramos: así una tarjeta suelta con sus condiciones
 * guardadas no las pierde el día que se le junta un tramo nuevo.
 */
async function condicionesDeLasCuentas(
  userId: string,
  debts: readonly Debt[],
): Promise<Record<string, CondicionesDeCredito>> {
  const rows = await sql`SELECT * FROM credit_terms WHERE user_id = ${userId}`;
  const guardadas = new Map(
    (rows as Record<string, unknown>[]).map((r) => [String(r.account_key), mapCondiciones(r)]),
  );
  const cuentas = new Map<string, Debt[]>();
  for (const d of debts) cuentas.set(claveDeCuenta(d), [...(cuentas.get(claveDeCuenta(d)) ?? []), d]);

  const out: Record<string, CondicionesDeCredito> = {};
  for (const [clave, tramos] of cuentas) {
    const fila = guardadas.get(clave) ?? tramos.map((t) => guardadas.get(t.id)).find(Boolean) ?? null;
    out[clave] = condicionesDeLaCuenta(tramos, fila);
  }
  return out;
}

/**
 * Une los tramos de una misma tarjeta (mismo banco y cuatro últimos dígitos)
 * que estén sueltos. Ver tarjetas-auto.ts: unirlos era un paso escondido que
 * nadie daba, y sin él el abono no se reparte como el banco.
 */
async function agruparTarjetasSolas(userId: string, rows: readonly Record<string, unknown>[]): Promise<boolean> {
  const asignaciones = agrupacionesAutomaticas(
    rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind ?? ''),
      status: String(r.status ?? ''),
      issuer: (r.issuer as string | null) ?? null,
      accountLast4: (r.account_last4 as string | null) ?? null,
      cardGroup: (r.card_group as string | null) ?? null,
      cardGroupManual: Boolean(r.card_group_manual),
      currentBalance: num(r.current_balance),
    })),
  );
  for (const a of asignaciones) {
    await sql`
      UPDATE debts SET card_group = ${a.cardGroup}::uuid, updated_at = now()
       WHERE id = ${a.id}::uuid AND user_id = ${userId} AND card_group IS NULL
    `;
  }
  return asignaciones.length > 0;
}

function claveDeFecha(value: unknown): string | null {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/** El último estado de cada tarjeta del usuario, con lo abonado desde el cierre. */
export async function ultimosEstadosDeTarjeta(userId: string): Promise<Record<string, CardStatementInfo>> {
  const rows = await sql`
    SELECT DISTINCT ON (s.card_group)
           s.card_group, s.closing_date, s.minimum_due, s.due_date, s.new_balance, s.interest_charged,
           COALESCE((
             SELECT SUM(m.amount)
               FROM debt_movements m
               JOIN debts d ON d.id = m.debt_id
              WHERE d.user_id = ${userId}
                AND d.card_group = s.card_group
                AND m.kind = 'payment'
                AND m.occurred_at >= s.closing_date + INTERVAL '1 day'
           ), 0) AS paid_since
      FROM card_statements s
     WHERE s.user_id = ${userId}
     ORDER BY s.card_group, s.closing_date DESC
  `;
  const out: Record<string, CardStatementInfo> = {};
  for (const r of rows as Record<string, unknown>[]) {
    const grupo = String(r.card_group);
    out[grupo] = {
      cardGroup: grupo,
      closingDate: claveDeFecha(r.closing_date) ?? '',
      minimumDue: num(r.minimum_due),
      dueDate: claveDeFecha(r.due_date),
      newBalance: r.new_balance == null ? null : num(r.new_balance),
      interestCharged: r.interest_charged == null ? null : num(r.interest_charged),
      paidSinceClosing: round2(num(r.paid_since)),
    };
  }
  return out;
}

/**
 * Lo que cambió cada tramo de la tarjeta DESPUÉS del cierre: abonos en
 * negativo; cargos, comisiones, intereses y ajustes en positivo (la misma suma
 * que da el saldo en `ledgerTotals`). Restado al saldo de hoy da el del cierre,
 * que es el que imprime el estado. El límite es el de `ultimosEstadosDeTarjeta`.
 */
export async function movidoDesdeElCierre(
  userId: string,
  cardGroup: string,
  closingDate: string,
): Promise<Record<string, number>> {
  const rows = await sql`
    SELECT m.debt_id,
           SUM(CASE WHEN m.kind = 'payment' THEN -m.amount ELSE m.amount END) AS movido
      FROM debt_movements m
      JOIN debts d ON d.id = m.debt_id
     WHERE d.user_id = ${userId}
       AND d.card_group = ${cardGroup}::uuid
       AND m.occurred_at >= ${closingDate}::date + INTERVAL '1 day'
     GROUP BY m.debt_id
  `;
  return Object.fromEntries(
    (rows as Record<string, unknown>[]).map((r) => [String(r.debt_id), round2(num(r.movido))]),
  );
}

/** Todas las deudas del usuario, con el interés del mes ya devengado. */
export async function listDebts(userId: string, now: Date = new Date()): Promise<DebtsSnapshot> {
  await ensureDebtSchema();

  const initial = await sql`
    SELECT * FROM debts WHERE user_id = ${userId} AND status <> 'archived'
    ORDER BY current_balance DESC, created_at DESC
  `;

  // Devenga lo pendiente antes de proyectar: si no, la cuota y el saldo que ve
  // el usuario serían los del mes pasado. Y antes, junta los tramos sueltos de
  // una misma tarjeta, para que se abonen como una sola.
  let changed = await agruparTarjetasSolas(userId, initial as Record<string, unknown>[]);
  for (const row of initial) {
    if (await accrueDueInterest(mapDebt(row as Record<string, unknown>), now)) changed = true;
  }

  const rows = changed
    ? await sql`
        SELECT * FROM debts WHERE user_id = ${userId} AND status <> 'archived'
        ORDER BY current_balance DESC, created_at DESC
      `
    : initial;

  const debts = await Promise.all(
    rows.map(async (row) => {
      const debt = mapDebt(row as Record<string, unknown>);
      return decorate(debt, await ledgerTotals(debt.id), now);
    }),
  );

  const portfolioInput: PortfolioDebt[] = debts
    .filter((d) => d.currentBalance > 0)
    .map((d) => ({
      id: d.id,
      name: d.name,
      balance: d.currentBalance,
      monthlyRate: d.projection.monthlyRate,
      installment: d.projection.installment,
      monthlyInterest: d.projection.monthlyInterest,
      monthsToPayoff: d.projection.monthsToPayoff,
      neverPaysOff: d.projection.neverPaysOff,
      status: d.projection.status,
    }));

  const [cardStatements, creditTerms, enMetas, papelera] = await Promise.all([
    ultimosEstadosDeTarjeta(userId).catch(() => ({})),
    condicionesDeLasCuentas(userId, debts).catch(() => ({})),
    // Un adorno del menú: si falla (o la tabla de metas aún no existe), el
    // menú ofrece pasar a Metas y el servidor descarta la copia al crearla.
    deudasConMeta(userId).catch(() => [] as string[]),
    listarPapelera(userId).catch(() => [] as DeudaEnPapelera[]),
  ]);
  return { debts, portfolio: buildPortfolio(portfolioInput, now), cardStatements, creditTerms, enMetas, papelera };
}

/** Las deudas del usuario enganchadas a alguna meta del Plan, de cualquier estado. */
async function deudasConMeta(userId: string): Promise<string[]> {
  const rows = await sql`
    SELECT DISTINCT debt_id FROM finance_goals
     WHERE user_id = ${userId} AND debt_id IS NOT NULL
  `;
  return (rows as Record<string, unknown>[]).map((r) => String(r.debt_id));
}

/**
 * Cobra el interés que esté pendiente en las deudas vivas del usuario.
 *
 * `listDebts` ya lo hace al abrir Deudas. El Plan no lo hacía: leía el saldo
 * guardado tal cual, así que el día que cerraba un ciclo la meta de una
 * tarjeta decía «faltan $523.40» y Deudas, al abrirla después, «$533.86». Las
 * dos pantallas tienen que hablar del mismo saldo sin depender de cuál se
 * abrió antes.
 *
 * Es barato casi siempre: una consulta, y por deuda solo cuentas en memoria
 * hasta que de verdad cierra un ciclo. Y es seguro repetirlo: el índice único
 * por (deuda, mes) descarta el doble cobro, igual que en `listDebts`.
 *
 * Devuelve si algún saldo cambió.
 */
export async function devengarPendiente(userId: string, now: Date = new Date()): Promise<boolean> {
  await ensureDebtSchema();
  const rows = await sql`
    SELECT * FROM debts
     WHERE user_id = ${userId} AND status = 'active' AND current_balance > 0
  `;
  let cambio = false;
  for (const row of rows) {
    if (await accrueDueInterest(mapDebt(row as Record<string, unknown>), now)) cambio = true;
  }
  return cambio;
}

/** Lo mínimo que el Plan Financiero necesita saber de cada crédito. */
export interface CreditForPlan {
  id: string;
  name: string;
  balance: number;
  installment: number;
  monthlyInterest: number;
  monthsToPayoff: number | null;
  /**
   * YYYY-MM-DD: cuándo termina a la cuota de hoy. Es la fecha que lleva la
   * meta del Plan cuando sigue a esta deuda (ver `fechaQueProponeLaDeuda`).
   */
  payoffDate: string | null;
  neverPaysOff: boolean;
  /** 0-100: qué parte de la cuota corresponde al negocio. */
  businessShare: number;
  /** Recibo de Pagos que ya cobra esta cuota; null = el plan la resta él. */
  linkedPaymentId: string | null;
  /** El usuario ya revisó el posible duplicado y dijo que son distintos. */
  duplicateDismissed: boolean;
  /** Para poder emparejar por nombre con el recibo («Auto» / emisor «Vexa»). */
  issuer: string | null;
  /**
   * Lo que el plan necesita para pintar una tarjeta COMO en Deudas: sus tramos
   * juntos, la promoción de cada uno y su aviso. Sin esto el plan listaba
   * «Compras 2741», «Unlimited Cash 2741» y «Saldo nuevo 2741» como tres
   * deudas sueltas, y las dos pantallas parecían hablar de cosas distintas.
   */
  cardGroup: string | null;
  /**
   * Qué es: el plan pinta una tarjeta con su plástico y un préstamo con su
   * emoji. Sin él, un préstamo del auto salía con un plástico de tarjeta.
   */
  kind: DebtKind;
  accountLast4: string | null;
  currency: string;
  rate: number;
  ratePeriod: RatePeriod;
  /** YYYY-MM-DD */
  promoEndsOn: string | null;
  /** Siempre APR, como en `Debt`. */
  rateAfterPromo: number | null;
  /** Para que el aviso del 0 % diga lo mismo que en Deudas, diferido incluido. */
  promoKind: TipoDePromo;
  deferredInterest: number | null;
  /** YYYY-MM-DD: desde cuándo corre un interés diferido. */
  openedAt: string | null;
  /**
   * Lo que exige el banco este mes: el mínimo de Deudas, con las condiciones
   * de su cuenta (ver `minimosDelBanco`). Lo que pasa de aquí en `installment`
   * es el plan del usuario para liquidarla, no una obligación.
   */
  minimumPayment: number;
  /** Día del mes en que vence: decide cuántas cuotas caben antes del fin del 0 %. */
  dueDay: number | null;
  /** Lo abonado este mes. Lo pone `finance-data.ts` con `abonosDelMes`. */
  paidThisMonth?: number;
}

/** Lo que se abonó este mes a una deuda, siga viva o ya esté liquidada. */
export interface AbonoDelMes {
  debtId: string;
  name: string;
  total: number;
  businessShare: number;
  linkedPaymentId: string | null;
}

/**
 * Los abonos del mes en curso, por deuda.
 *
 * Con las reglas del ahorro (`ahorro-data.ts`), para que las dos tarjetas del
 * Plan digan lo mismo: el día se lee en Miami, y una deuda en la papelera no
 * cuenta.
 */
export async function abonosDelMes(userId: string, now: Date = new Date()): Promise<AbonoDelMes[]> {
  await ensureDebtSchema();
  const { year, month } = diaDeHoy(now);
  const mes = `${year}-${String(month).padStart(2, '0')}`;
  const rows = await sql`
    SELECT d.id, d.name, d.business_share, d.linked_payment_id, SUM(m.amount) AS total
      FROM debt_movements m
      JOIN debts d ON d.id = m.debt_id
     WHERE m.user_id = ${userId} AND m.kind = 'payment'
       AND COALESCE(d.status, 'active') <> 'archived'
       -- Un día de más: el día 1 de Miami empieza dentro del día 1 de UTC.
       AND m.occurred_at >= ${`${mes}-01`}::date - 1
       AND TO_CHAR(CASE WHEN m.occurred_at = DATE_TRUNC('day', m.occurred_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                        THEN m.occurred_at AT TIME ZONE 'UTC'
                        ELSE m.occurred_at AT TIME ZONE ${APP_TZ}::text END, 'YYYY-MM') = ${mes}
     GROUP BY d.id, d.name, d.business_share, d.linked_payment_id
  `;
  return (rows as Record<string, unknown>[]).map((r) => ({
    debtId: String(r.id),
    name: String(r.name ?? ''),
    total: num(r.total),
    businessShare: normalizeShare(r.business_share),
    linkedPaymentId: (r.linked_payment_id as string | null) ?? null,
  }));
}

/**
 * Créditos activos proyectados, para el Plan Financiero.
 *
 * Deliberadamente NO devenga intereses ni consulta el libro mayor: es una sola
 * consulta y el resto es cálculo puro. `listDebts` hace una consulta por deuda
 * para el desglose, y el plan no necesita ese detalle — solo la cuota y lo que
 * cuesta al mes.
 */
export async function listCreditsForPlan(
  userId: string,
  now: Date = new Date(),
): Promise<CreditForPlan[]> {
  await ensureDebtSchema();
  const [rows, filasDeCondiciones] = await Promise.all([
    sql`
      SELECT id, name, current_balance, rate, rate_period, strategy,
             term_months, payoff_date, custom_payment, min_percent, min_floor,
             min_includes_interest, extra_monthly, business_share,
             promo_ends_on, rate_after_promo, cycle_days, due_day,
             linked_payment_id, duplicate_dismissed, issuer,
             card_group, kind, account_last4, currency,
             promo_kind, deferred_interest, opened_at
      FROM debts
      WHERE user_id = ${userId} AND status = 'active' AND current_balance > 0
    `,
    // Las condiciones solo afinan el mínimo. Si su consulta falla, el mínimo
    // sale de las de por defecto y el plan sigue con todos sus créditos: sin
    // este `.catch` se caía la lista entera, y con ella las cuotas del mes.
    sql`SELECT * FROM credit_terms WHERE user_id = ${userId}`.catch(() => []),
  ]);
  const guardadas = new Map(
    (filasDeCondiciones as Record<string, unknown>[]).map((r) => [String(r.account_key), mapCondiciones(r)]),
  );

  const proyectados = rows.map((raw) => {
    const row = raw as Record<string, unknown>;
    const balance = num(row.current_balance);
    // Con tipo propio: dentro del objeto, el literal se ensancha a `string`.
    const promoKind: TipoDePromo = row.promo_kind === 'diferido' ? 'diferido' : 'cero';
    const projection = projectDebt({
      balance,
      rate: num(row.rate),
      ratePeriod: (row.rate_period as RatePeriod) ?? 'monthly',
      strategy: (row.strategy as PayoffStrategy) ?? 'fixed_installment',
      termMonths: numOrNull(row.term_months),
      payoffDate: dateKey(row.payoff_date),
      customPayment: numOrNull(row.custom_payment),
      minPercent: numOrNull(row.min_percent),
      minFloor: numOrNull(row.min_floor),
      minIncludesInterest: row.min_includes_interest === true,
      extraMonthly: num(row.extra_monthly),
      // La promocion y los dias del ciclo: sin ellos la proyeccion trata un
      // 0 % temporal como eterno y el interes del mes no cuadra con el banco.
      promoEndsOn: dateKey(row.promo_ends_on),
      rateAfterPromo: numOrNull(row.rate_after_promo),
      cycleDays: numOrNull(row.cycle_days),
      // Sin el día de vencimiento, «antes de una fecha» contaba meses de
      // calendario y salía una cuota de más: el Plan pedía la mitad que Deudas
      // de una tarjeta a la que solo le quedaba un vencimiento.
      dueDay: numOrNull(row.due_day),
      now,
    });
    return {
      id: String(row.id),
      name: String(row.name ?? ''),
      balance,
      installment: projection.installment,
      monthlyInterest: projection.monthlyInterest,
      monthsToPayoff: projection.monthsToPayoff,
      payoffDate: projection.payoffDate,
      neverPaysOff: projection.neverPaysOff,
      businessShare: normalizeShare(row.business_share),
      linkedPaymentId: (row.linked_payment_id as string | null) ?? null,
      duplicateDismissed: Boolean(row.duplicate_dismissed),
      issuer: (row.issuer as string | null) ?? null,
      cardGroup: (row.card_group as string | null) ?? null,
      kind: (row.kind as DebtKind) ?? 'other',
      accountLast4: (row.account_last4 as string | null) ?? null,
      currency: (row.currency as string | null) ?? 'USD',
      rate: num(row.rate),
      ratePeriod: (row.rate_period as RatePeriod) ?? 'monthly',
      promoEndsOn: dateKey(row.promo_ends_on),
      rateAfterPromo: numOrNull(row.rate_after_promo),
      promoKind,
      deferredInterest: numOrNull(row.deferred_interest),
      openedAt: claveDeFecha(row.opened_at),
      dueDay: numOrNull(row.due_day),
      // Para el mínimo: la estrategia y los campos de la regla de una suelta.
      strategy: (row.strategy as PayoffStrategy) ?? 'fixed_installment',
      minPercent: numOrNull(row.min_percent),
      minFloor: numOrNull(row.min_floor),
      minIncludesInterest: row.min_includes_interest === true,
    };
  });

  const minimos = minimosDelBanco(proyectados, guardadas);
  return proyectados.map(({ strategy: _s, minPercent: _p, minFloor: _f, minIncludesInterest: _i, ...credito }) => ({
    ...credito,
    minimumPayment: minimos.get(credito.id) ?? credito.installment,
  }));
}

export async function getDebt(
  userId: string,
  debtId: string,
  now: Date = new Date(),
): Promise<DebtWithProjection | null> {
  await ensureDebtSchema();
  const rows = await sql`SELECT * FROM debts WHERE id = ${debtId} AND user_id = ${userId} LIMIT 1`;
  if (rows.length === 0) return null;

  let debt = mapDebt(rows[0] as Record<string, unknown>);
  if (await accrueDueInterest(debt, now)) {
    const fresh = await sql`SELECT * FROM debts WHERE id = ${debtId} LIMIT 1`;
    if (fresh.length > 0) debt = mapDebt(fresh[0] as Record<string, unknown>);
  }
  return decorate(debt, await ledgerTotals(debt.id), now);
}

export async function listMovements(
  userId: string,
  debtId: string,
  limit = 60,
): Promise<DebtMovement[]> {
  await ensureDebtSchema();
  const rows = await sql`
    SELECT * FROM debt_movements
    WHERE debt_id = ${debtId} AND user_id = ${userId}
    ORDER BY occurred_at DESC, created_at DESC
    LIMIT ${Math.min(Math.max(1, limit), 300)}
  `;
  return rows.map((r) => mapMovement(r as Record<string, unknown>));
}

// ─── Escritura ────────────────────────────────────────────────────────────────

/**
 * Da de alta una deuda y siembra el saldo inicial como el PRIMER movimiento del
 * libro mayor, en vez de escribirlo directo en `current_balance`. Así el saldo
 * es derivable desde el minuto cero y no hay dos caminos para llegar a él.
 */
export async function createDebt(
  userId: string,
  input: CreateDebtInput,
  now: Date = new Date(),
): Promise<DebtWithProjection> {
  await ensureDebtSchema();

  const balance = round2(safeAmount(input.balance));
  const nowIso = now.toISOString();
  const strategy = input.strategy ?? 'fixed_installment';

  // Una cuota fija es una cuota PACTADA: se congela al dar de alta y no se
  // recalcula nunca más. Si se recalculara sobre el saldo vivo, abonar de más
  // bajaría la cuota en vez de acortar el plazo y la fecha de liquidación se
  // alejaría eternamente — justo lo contrario de lo que promete el simulador.
  const lockedPayment =
    input.customPayment ??
    (strategy === 'fixed_installment' && input.termMonths
      ? frenchInstallment(balance, toMonthlyRate(input.rate, input.ratePeriod ?? 'monthly'), input.termMonths)
      : null);

  const rows = await sql`
    INSERT INTO debts (
      user_id, name, kind, issuer, account_last4, currency,
      original_amount, current_balance, rate, rate_period, strategy,
      term_months, payoff_date, custom_payment, min_percent, min_floor, min_includes_interest,
      extra_monthly, business_share,
      promo_ends_on, rate_after_promo, cycle_days, statement_day,
      credit_limit, due_day, last_accrual_at, opened_at, status, note, created_at, updated_at
    ) VALUES (
      ${userId}, ${input.name}, ${input.kind ?? 'credit_card'}, ${input.issuer ?? null},
      ${input.accountLast4 ?? null}, ${input.currency ?? 'USD'},
      ${balance}, ${balance}, ${safeAmount(input.rate)}, ${input.ratePeriod ?? 'monthly'},
      ${strategy}, ${input.termMonths ?? null}, ${input.payoffDate || null},
      ${lockedPayment}, ${input.minPercent ?? null}, ${input.minFloor ?? null},
      ${input.minIncludesInterest === true},
      ${safeAmount(input.extraMonthly)}, ${normalizeShare(input.businessShare)},
      ${input.promoEndsOn ?? null}, ${input.rateAfterPromo ?? null},
      ${input.cycleDays ?? null}, ${input.statementDay ?? null},
      ${input.creditLimit ?? null}, ${input.dueDay ?? 1},
      ${nowIso}, ${nowIso}, 'active', ${input.note ?? null}, now(), now()
    ) RETURNING *
  `;
  const debt = mapDebt(rows[0] as Record<string, unknown>);

  if (balance > 0) {
    await sql`
      INSERT INTO debt_movements
        (debt_id, user_id, kind, amount, principal_part, balance_before, balance_after, note, occurred_at)
      VALUES (${debt.id}, ${userId}, 'charge', ${balance}, ${balance}, 0, ${balance},
              'Saldo inicial declarado', ${nowIso})
    `;
  }

  const totals = await recomputeBalance(debt.id);
  return decorate({ ...debt, currentBalance: totals.balance }, totals, now);
}

export async function updateDebt(
  userId: string,
  debtId: string,
  input: UpdateDebtInput,
  now: Date = new Date(),
): Promise<DebtWithProjection | null> {
  await ensureDebtSchema();
  const existing = await sql`SELECT * FROM debts WHERE id = ${debtId} AND user_id = ${userId} LIMIT 1`;
  if (existing.length === 0) return null;
  const current = mapDebt(existing[0] as Record<string, unknown>);

  // Renegociar el plazo vuelve a pactar la cuota sobre el saldo que queda hoy —
  // salvo que el usuario dicte una cuota concreta, que siempre manda.
  const strategy = input.strategy ?? current.strategy;
  const term = input.termMonths === undefined ? current.termMonths : input.termMonths;
  let nextPayment = input.customPayment === undefined ? current.customPayment : input.customPayment;
  if (
    input.customPayment === undefined &&
    input.termMonths !== undefined &&
    strategy === 'fixed_installment' &&
    term
  ) {
    nextPayment = frenchInstallment(
      current.currentBalance,
      toMonthlyRate(input.rate ?? current.rate, input.ratePeriod ?? current.ratePeriod),
      term,
    );
  }

  // COALESCE-por-campo: lo que no venga en el cuerpo se queda como estaba.
  await sql`
    UPDATE debts SET
      name           = ${input.name ?? current.name},
      kind           = ${input.kind ?? current.kind},
      issuer         = ${input.issuer === undefined ? current.issuer : input.issuer},
      account_last4  = ${input.accountLast4 === undefined ? current.accountLast4 : input.accountLast4},
      currency       = ${input.currency ?? current.currency},
      rate           = ${input.rate === undefined ? current.rate : safeAmount(input.rate)},
      rate_period    = ${input.ratePeriod ?? current.ratePeriod},
      strategy       = ${strategy},
      term_months    = ${term},
      payoff_date    = ${input.payoffDate === undefined ? current.payoffDate : (input.payoffDate || null)},
      custom_payment = ${nextPayment},
      min_percent    = ${input.minPercent === undefined ? current.minPercent : input.minPercent},
      min_floor      = ${input.minFloor === undefined ? current.minFloor : input.minFloor},
      min_includes_interest = ${
        input.minIncludesInterest === undefined ? current.minIncludesInterest : input.minIncludesInterest
      },
      extra_monthly  = ${input.extraMonthly === undefined ? current.extraMonthly : safeAmount(input.extraMonthly)},
      business_share = ${input.businessShare === undefined ? current.businessShare : normalizeShare(input.businessShare)},
      linked_payment_id = ${input.linkedPaymentId === undefined ? current.linkedPaymentId : (input.linkedPaymentId || null)},
      duplicate_dismissed = ${input.duplicateDismissed === undefined ? current.duplicateDismissed : input.duplicateDismissed},
      promo_ends_on    = ${input.promoEndsOn === undefined ? current.promoEndsOn : input.promoEndsOn},
      rate_after_promo = ${input.rateAfterPromo === undefined ? current.rateAfterPromo : input.rateAfterPromo},
      cycle_days       = ${input.cycleDays === undefined ? current.cycleDays : input.cycleDays},
      statement_day    = ${input.statementDay === undefined ? current.statementDay : input.statementDay},
      credit_limit   = ${input.creditLimit === undefined ? current.creditLimit : input.creditLimit},
      due_day        = ${input.dueDay ?? current.dueDay},
      status         = ${input.status ?? current.status},
      note           = ${input.note === undefined ? current.note : input.note},
      updated_at     = now()
    WHERE id = ${debtId} AND user_id = ${userId}
  `;
  return getDebt(userId, debtId, now);
}

// ─── Papelera ─────────────────────────────────────────────────────────────────
//
// Desde la app ya no se borra NINGUNA deuda de verdad. Antes «Borrar» era un
// DELETE, y en cascada se llevaba el libro mayor entero (abonos, intereses,
// cargos); el 7 nov 2026 el dueño perdió así sus tarjetas al borrarlas desde el
// Plan, y la única salida fue restaurar la base a una hora anterior.
//
// Ahora borrar es archivar con fecha (`deleted_at`). Todo lo demás se queda
// donde estaba: el libro mayor, los estados de cuenta, las condiciones del
// banco, el enlace con su meta. Las pantallas ya ignoraban `archived` —el
// listado, el Plan, el abono a la tarjeta, el cron del 0 %—, así que la deuda
// desaparece de todas partes y vuelve entera al recuperarla.

/** Manda una deuda a la papelera. false = no existe, no es del usuario o ya estaba. */
export async function mandarDeudaAPapelera(userId: string, debtId: string): Promise<boolean> {
  await ensureDebtSchema();
  const rows = await sql`
    UPDATE debts SET status = 'archived', deleted_at = now(), updated_at = now()
     WHERE id = ${debtId} AND user_id = ${userId} AND status <> 'archived'
    RETURNING id
  `;
  return rows.length > 0;
}

/**
 * Manda una tarjeta entera a la papelera: todos sus tramos en un solo gesto.
 *
 * Antes era un DELETE que se llevaba también los estados de cuenta y las
 * condiciones del banco. Ahora no se toca nada de eso: sin fila activa que los
 * pida no se ven, y si la tarjeta vuelve, vuelve con su mínimo y sus reglas.
 *
 * Los tramos que ya estaban en la papelera conservan su propia fecha: se
 * borraron en otro gesto y se recuperan por separado.
 *
 * Devuelve cuántos tramos se archivaron; 0 = la tarjeta no es del usuario.
 */
export async function mandarTarjetaAPapelera(userId: string, cardGroup: string): Promise<number> {
  await ensureDebtSchema();
  const rows = await sql`
    UPDATE debts SET status = 'archived', deleted_at = now(), updated_at = now()
     WHERE user_id = ${userId} AND card_group = ${cardGroup}::uuid AND status <> 'archived'
    RETURNING id
  `;
  return rows.length;
}

/**
 * Saca de la papelera la deuda `debtId` y, si era un tramo, los demás tramos
 * de su tarjeta que se borraron EN EL MISMO GESTO (misma `deleted_at`). Así
 * «Deshacer» tras borrar una tarjeta de tres tramos devuelve los tres, y
 * recuperar un tramo suelto no resucita otro que se borró la semana anterior.
 *
 * El estado vuelve a salir del saldo, como en `recomputeBalance`. Si pasó un
 * ciclo en la papelera, el siguiente `listDebts` devenga ese interés: la
 * deuda siguió existiendo en el banco mientras aquí no se veía.
 *
 * Devuelve cuántas filas volvieron; 0 = no estaba en la papelera del usuario.
 */
export async function restaurarDeLaPapelera(userId: string, debtId: string): Promise<number> {
  await ensureDebtSchema();
  const rows = await sql`
    WITH objetivo AS (
      SELECT id, card_group, deleted_at FROM debts
       WHERE id = ${debtId} AND user_id = ${userId} AND status = 'archived'
    )
    UPDATE debts d SET
      status = CASE WHEN d.current_balance > 0 THEN 'active' ELSE 'paid_off' END,
      deleted_at = NULL,
      updated_at = now()
      FROM objetivo o
     WHERE d.user_id = ${userId} AND d.status = 'archived'
       AND (
         d.id = o.id
         OR (o.card_group IS NOT NULL AND d.card_group = o.card_group
             AND d.deleted_at IS NOT DISTINCT FROM o.deleted_at)
       )
    RETURNING d.id
  `;
  return rows.length;
}

/** Lo que está en la papelera, lo más reciente primero. */
export async function listarPapelera(userId: string): Promise<DeudaEnPapelera[]> {
  await ensureDebtSchema();
  const rows = await sql`
    SELECT id, name, kind, issuer, account_last4, card_group, current_balance, currency, deleted_at
      FROM debts
     WHERE user_id = ${userId} AND status = 'archived'
     ORDER BY deleted_at DESC NULLS LAST, name ASC
  `;
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    name: String(r.name ?? ''),
    kind: String(r.kind ?? 'other') as DebtKind,
    issuer: (r.issuer as string | null) ?? null,
    accountLast4: (r.account_last4 as string | null) ?? null,
    cardGroup: (r.card_group as string | null) ?? null,
    balance: round2(num(r.current_balance)),
    currency: String(r.currency ?? 'USD'),
    deletedAt: r.deleted_at == null ? null : iso(r.deleted_at),
  }));
}

export interface RegisterPaymentInput {
  amount: number;
  paymentMethod?: string | null;
  note?: string | null;
  occurredAt?: Date;
}

export interface RegisterPaymentResult {
  debt: DebtWithProjection;
  movement: DebtMovement;
  /** Reparto real del abono: lo que hace visible la lógica del banco. */
  split: {
    fees: number;
    interest: number;
    principal: number;
    overpayment: number;
  };
}

/**
 * Registra un abono aplicando la cascada del banco (comisiones → interés →
 * capital) y guardando el reparto en el propio movimiento, para que el historial
 * pueda mostrar mes a mes cuánto se fue en intereses y cuánto bajó la deuda.
 *
 * Si el usuario paga de más, solo se asienta lo que realmente se debía y el
 * sobrante se devuelve para avisarlo: el libro mayor nunca queda en negativo.
 */
export async function registerPayment(
  userId: string,
  debtId: string,
  input: RegisterPaymentInput,
  now: Date = new Date(),
): Promise<RegisterPaymentResult | null> {
  await ensureDebtSchema();

  // Una deuda en la papelera no se abona: el abono movería un saldo que no se
  // ve en ninguna pantalla. Para abonarla, primero se recupera.
  const rows = await sql`
    SELECT * FROM debts WHERE id = ${debtId} AND user_id = ${userId} AND status <> 'archived' LIMIT 1
  `;
  if (rows.length === 0) return null;

  // Devengar antes de cobrar: el interés del ciclo tiene que estar en el libro
  // para que el reparto de este abono sea el correcto.
  let debt = mapDebt(rows[0] as Record<string, unknown>);
  if (await accrueDueInterest(debt, now)) {
    const fresh = await sql`SELECT * FROM debts WHERE id = ${debtId} LIMIT 1`;
    debt = mapDebt(fresh[0] as Record<string, unknown>);
  }

  const totals = await ledgerTotals(debtId);
  const principalOwed = round2(Math.max(0, totals.balance - totals.interestOwed - totals.feesOwed));
  const requested = round2(safeAmount(input.amount));

  const split = allocatePayment({
    balance: principalOwed,
    accruedInterest: totals.interestOwed,
    pendingFees: totals.feesOwed,
    payment: requested,
  });

  const applied = round2(split.fees + split.interest + split.principal);
  const balanceAfter = round2(Math.max(0, totals.balance - applied));
  const occurredAt = (input.occurredAt ?? now).toISOString();

  const inserted = await sql`
    INSERT INTO debt_movements
      (debt_id, user_id, kind, amount, interest_part, principal_part, fees_part,
       balance_before, balance_after, payment_method, period_key, note, occurred_at)
    VALUES (
      ${debtId}, ${userId}, 'payment', ${applied}, ${split.interest}, ${split.principal}, ${split.fees},
      ${totals.balance}, ${balanceAfter}, ${input.paymentMethod ?? null},
      ${toPeriodKey(input.occurredAt ?? now)}, ${input.note ?? null}, ${occurredAt}
    ) RETURNING *
  `;

  const after = await recomputeBalance(debtId);
  const refreshed = await sql`SELECT * FROM debts WHERE id = ${debtId} LIMIT 1`;
  const finalDebt = mapDebt(refreshed[0] as Record<string, unknown>);

  return {
    debt: decorate(finalDebt, after, now),
    movement: mapMovement(inserted[0] as Record<string, unknown>),
    split: {
      fees: split.fees,
      interest: split.interest,
      principal: split.principal,
      overpayment: split.overpayment,
    },
  };
}

// ─── Tarjeta con tramos ───────────────────────────────────────────────────────

/** Suelta la tarjeta `grupo` si se ha quedado con un solo tramo: eso ya no es una tarjeta con tramos. */
async function soltarSiQuedaUno(userId: string, grupo: string): Promise<void> {
  await sql`
    UPDATE debts SET card_group = NULL, updated_at = now()
     WHERE user_id = ${userId} AND card_group = ${grupo}::uuid
       AND (SELECT COUNT(*) FROM debts WHERE user_id = ${userId} AND card_group = ${grupo}::uuid) = 1
  `;
}

export type CardGroupResult = { ok: true } | { ok: false; status: 404 | 422; message: string };

/**
 * Mete una deuda en la tarjeta de otra, o la saca (`withDebtId` null).
 *
 * Solo tarjetas de crédito: un préstamo no tiene tramos, y mezclarlo con una
 * tarjeta haría que un abono a la tarjeta acabara pagando el coche.
 */
export async function setCardGroup(
  userId: string,
  debtId: string,
  withDebtId: string | null,
): Promise<CardGroupResult> {
  await ensureDebtSchema();
  const rows = await sql`SELECT id, kind, card_group FROM debts WHERE id = ${debtId} AND user_id = ${userId} LIMIT 1`;
  if (rows.length === 0) return { ok: false, status: 404, message: 'Deuda no encontrada' };
  const antes = (rows[0].card_group as string | null) ?? null;

  if (withDebtId === null) {
    // Separada a mano: la unión automática ya no la vuelve a juntar.
    await sql`
      UPDATE debts SET card_group = NULL, card_group_manual = true, updated_at = now()
       WHERE id = ${debtId} AND user_id = ${userId}
    `;
    if (antes) await soltarSiQuedaUno(userId, antes);
    return { ok: true };
  }

  if (withDebtId === debtId) return { ok: false, status: 422, message: 'Una deuda no es tramo de sí misma' };
  const otra = await sql`SELECT id, kind, card_group FROM debts WHERE id = ${withDebtId} AND user_id = ${userId} LIMIT 1`;
  if (otra.length === 0) return { ok: false, status: 404, message: 'La otra deuda no existe' };
  if (rows[0].kind !== 'credit_card' || otra[0].kind !== 'credit_card') {
    return { ok: false, status: 422, message: 'Solo las tarjetas de crédito tienen tramos' };
  }

  const grupo = (otra[0].card_group as string | null) ?? String(otra[0].id);
  await sql`
    UPDATE debts SET card_group = ${grupo}::uuid, card_group_manual = false, updated_at = now()
     WHERE user_id = ${userId} AND id IN (${debtId}::uuid, ${withDebtId}::uuid)
  `;
  if (antes && antes !== grupo) await soltarSiQuedaUno(userId, antes);
  return { ok: true };
}

export interface CardPaymentInput {
  amount: number;
  /** El mínimo del estado de cuenta: decide qué parte va a la tasa más baja. */
  minimumDue: number;
  paymentMethod?: string | null;
  note?: string | null;
  occurredAt?: Date;
}

export type CardPaymentResult =
  | { ok: true; allocation: CardAllocation; debts: DebtWithProjection[] }
  | { ok: false; status: 404 | 422; message: string };

/**
 * Un abono a la tarjeta entera, repartido entre sus tramos como el banco.
 *
 * Cada tramo recibe su parte como un abono normal —con su propia cascada de
 * comisiones → interés → capital— y una nota que dice de dónde salió: «$156
 * del mínimo», «$344 por encima del mínimo». Así el libro mayor de cada tramo
 * cuenta por qué bajó.
 *
 * El reparto lo calcula SIEMPRE el servidor, con los saldos de la base después
 * de devengar: lo que enseñó la pantalla es una vista previa, no una orden.
 *
 * No es atómico entre tramos: cada abono va por `registerPayment`, que devenga
 * y recalcula por su cuenta. Si la base falla a mitad, los tramos ya abonados
 * quedan abonados y el error dice cuáles; nada se asienta dos veces.
 */
export async function registerCardPayment(
  userId: string,
  cardGroup: string,
  input: CardPaymentInput,
  now: Date = new Date(),
): Promise<CardPaymentResult> {
  await ensureDebtSchema();
  const rows = await sql`
    SELECT * FROM debts
     WHERE user_id = ${userId} AND card_group = ${cardGroup}::uuid AND status = 'active'
  `;
  if (rows.length === 0) return { ok: false, status: 404, message: 'Tarjeta no encontrada' };

  // Devengar antes de repartir: el interés del ciclo cambia cuánto debe cada
  // tramo, y con él dónde cabe el abono.
  const tramos: Debt[] = [];
  for (const row of rows) {
    let debt = mapDebt(row as Record<string, unknown>);
    if (await accrueDueInterest(debt, now)) {
      const fresh = await sql`SELECT * FROM debts WHERE id = ${debt.id} LIMIT 1`;
      debt = mapDebt(fresh[0] as Record<string, unknown>);
    }
    tramos.push(debt);
  }

  // El reparto de ESTE banco. Si falla la lectura, la regla de EE. UU., que
  // es la que la app aplicaba siempre.
  const condiciones = await condicionesDeLasCuentas(userId, tramos).catch(() => ({}) as Record<string, CondicionesDeCredito>);
  const allocation = allocateCardPayment({
    tramos: tramos.map((d) => ({
      id: d.id,
      name: d.name,
      balance: d.currentBalance,
      rate: d.rate,
      ratePeriod: d.ratePeriod,
      promoEndsOn: d.promoEndsOn,
      rateAfterPromo: d.rateAfterPromo,
      promoKind: d.promoKind,
    })),
    amount: input.amount,
    minimumDue: input.minimumDue,
    // El día del servidor: decide si una promoción sigue viva, y solo cambia
    // de respuesta unas horas el mismo día en que caduca.
    hoy: toDateKey(now),
    regla: condiciones[cardGroup]?.abono ?? 'ley_eeuu',
  });

  if (allocation.applied <= 0) return { ok: false, status: 422, message: 'La tarjeta no tiene saldo que abonar' };
  if (allocation.overpayment > 0) {
    return {
      ok: false,
      status: 422,
      message: `Eso es más de lo que debe la tarjeta: le quedan ${round2(allocation.applied)}`,
    };
  }

  const total = round2(input.amount);
  const debts: DebtWithProjection[] = [];
  for (const part of allocation.parts) {
    const origen = [
      part.fromMinimum > 0 ? `$${part.fromMinimum.toFixed(2)} del mínimo` : null,
      part.fromExcess > 0 ? `$${part.fromExcess.toFixed(2)} por encima del mínimo` : null,
    ].filter(Boolean).join(' + ');
    const nota = [`Abono de $${total.toFixed(2)} a la tarjeta: ${origen}`, input.note?.trim() || null]
      .filter(Boolean)
      .join(' · ');
    const result = await registerPayment(
      userId,
      part.tramoId,
      { amount: part.amount, paymentMethod: input.paymentMethod ?? null, note: nota, occurredAt: input.occurredAt },
      now,
    );
    if (result) debts.push(result.debt);
  }

  return { ok: true, allocation, debts };
}

export type CreditTermsResult =
  | { ok: true; snapshot: DebtsSnapshot }
  | { ok: false; status: 404 | 422; message: string };

/**
 * Guarda las condiciones del banco de la cuenta a la que pertenece `debtId`
 * (su tarjeta entera, o ella si va suelta).
 *
 * En una deuda SUELTA la regla del mínimo vive en sus campos de siempre, los
 * que proyecta el motor y edita «Editar datos» (ver `condicionesDeLaCuenta`),
 * así que se escribe también ahí. En una tarjeta con tramos no se toca ningún
 * tramo: sus campos del mínimo son de cada saldo, no del contrato.
 */
export async function saveCreditTerms(
  userId: string,
  debtId: string,
  input: CondicionesValidas,
  now: Date = new Date(),
): Promise<CreditTermsResult> {
  await ensureDebtSchema();
  const found = await sql`
    SELECT id, kind, card_group FROM debts
     WHERE id = ${debtId} AND user_id = ${userId} AND status <> 'archived' LIMIT 1
  `;
  if (found.length === 0) return { ok: false, status: 404, message: 'Deuda no encontrada' };
  const row = found[0] as Record<string, unknown>;
  const clave = (row.card_group as string | null) ?? String(row.id);

  const tramos = (await sql`
    SELECT id, kind FROM debts
     WHERE user_id = ${userId} AND status <> 'archived' AND (id = ${clave}::uuid OR card_group = ${clave}::uuid)
  `) as Record<string, unknown>[];
  const ids = new Set(tramos.map((t) => String(t.id)));
  ids.add(String(row.id));
  if (input.promos.some((p) => !ids.has(p.debtId))) {
    return { ok: false, status: 422, message: 'Ese saldo no es de esta tarjeta' };
  }

  const { condiciones: c } = input;
  await sql`
    INSERT INTO credit_terms (
      user_id, account_key, preset, min_rule, min_percent, min_floor, min_fixed,
      payment_rule, late_fee, penalty_apr, updated_at
    ) VALUES (
      ${userId}, ${clave}::uuid, ${c.plantilla}, ${c.minimo.regla}, ${c.minimo.porcentaje}, ${c.minimo.piso},
      ${c.minimo.fijo}, ${c.abono}, ${c.atraso.cargo}, ${c.atraso.tasaPenal}, now()
    )
    ON CONFLICT (user_id, account_key) DO UPDATE SET
      preset = EXCLUDED.preset, min_rule = EXCLUDED.min_rule, min_percent = EXCLUDED.min_percent,
      min_floor = EXCLUDED.min_floor, min_fixed = EXCLUDED.min_fixed, payment_rule = EXCLUDED.payment_rule,
      late_fee = EXCLUDED.late_fee, penalty_apr = EXCLUDED.penalty_apr, updated_at = now()
  `;

  for (const p of input.promos) {
    await sql`
      UPDATE debts SET promo_kind = ${p.tipo}, deferred_interest = ${p.interesDiferido}::numeric, updated_at = now()
       WHERE id = ${p.debtId}::uuid AND user_id = ${userId}
    `;
  }

  // Las de tienda también tienen mínimo; un préstamo no, su cuota es la pactada.
  const solo = ids.size === 1 && (String(row.kind) === 'credit_card' || String(row.kind) === 'store');
  if (solo) {
    const campos = camposDelMinimo(c.minimo);
    await sql`
      UPDATE debts SET min_percent = ${campos.minPercent}::numeric, min_floor = ${campos.minFloor}::numeric,
             min_includes_interest = ${campos.minIncludesInterest}, updated_at = now()
       WHERE id = ${String(row.id)}::uuid AND user_id = ${userId}
    `;
  }

  return { ok: true, snapshot: await listDebts(userId, now) };
}

export interface CardStatementInput {
  /** YYYY-MM-DD: cierre del estado de cuenta. */
  closingDate: string;
  minimumDue: number;
  /** YYYY-MM-DD */
  dueDate: string | null;
  /** El interés que cobró ese estado, si se copió. */
  interestCharged?: number | null;
  /** El saldo de cada tramo según el estado; `apr` si el banco la cambió. */
  tramos: { debtId: string; balance: number; apr: number | null }[];
  /** Saldos del estado que Foody no tenía (un adelanto nunca dado de alta). */
  nuevos: { name: string; balance: number; apr: number; promoEndsOn: string | null }[];
}

export type CardStatementResult =
  | { ok: true; snapshot: DebtsSnapshot }
  | { ok: false; status: 404 | 422; message: string };

/**
 * Cuadra una tarjeta con su estado de cuenta (ver cuadre-tarjeta.ts).
 *
 * - Cada tramo recibe un AJUSTE por la diferencia: el historial no se toca, y
 *   el libro mayor cuenta por qué cambió el saldo.
 * - Si el banco cambió la tasa de un tramo que ya no está en promoción, se
 *   actualiza (en uno con promoción caducada, la de después).
 * - Los saldos que Foody no tenía se dan de alta ya dentro de la tarjeta.
 * - Se guarda el mínimo y su vencimiento: el abono los propone solos.
 */
export async function saveCardStatement(
  userId: string,
  cardGroup: string,
  input: CardStatementInput,
  now: Date = new Date(),
): Promise<CardStatementResult> {
  await ensureDebtSchema();
  const rows = await sql`
    SELECT * FROM debts
     WHERE user_id = ${userId} AND card_group = ${cardGroup}::uuid AND status = 'active'
  `;
  if (rows.length === 0) return { ok: false, status: 404, message: 'Tarjeta no encontrada' };

  // Devengar antes de comparar: el saldo de Foody tiene que ser el de hoy.
  const tramos: Debt[] = [];
  for (const row of rows) {
    let debt = mapDebt(row as Record<string, unknown>);
    if (await accrueDueInterest(debt, now)) {
      const fresh = await sql`SELECT * FROM debts WHERE id = ${debt.id} LIMIT 1`;
      debt = mapDebt(fresh[0] as Record<string, unknown>);
    }
    tramos.push(debt);
  }

  // El estado dice cuánto se debía al CIERRE: se compara con lo que Foody
  // tenía ese día, no con lo de hoy, que ya lleva los abonos posteriores.
  const nota = `Cuadre con el estado de cuenta del ${input.closingDate}`;
  const movido = await movidoDesdeElCierre(userId, cardGroup, input.closingDate);
  const cuando = momentoDelCuadre(input.closingDate, now);
  const ajustes = ajustesDeCuadre(
    saldosAlCierre(tramos.map((t) => ({ id: t.id, balance: t.currentBalance })), movido),
    input.tramos.map((t) => ({ debtId: t.debtId, saldo: t.balance })),
  );
  for (const a of ajustes) {
    await registerCharge(userId, a.debtId, { amount: a.ajuste, kind: 'adjustment', note: nota, occurredAt: cuando }, now);
  }

  for (const t of input.tramos) {
    if (t.apr == null) continue;
    const d = tramos.find((x) => x.id === t.debtId);
    if (!d) continue;
    const apr = round2(t.apr);
    // Con promoción, viva o caducada, la tasa que se cuadra es la de DESPUÉS:
    // la que cobrará lo que quede. Antes se saltaba mientras la promo seguía
    // viva, y un cambio del banco (23.74 → 23.99) no entraba hasta el fin,
    // justo cuando el aviso de fin del 0 % ya la había usado.
    if (d.promoEndsOn) {
      if (d.rateAfterPromo == null || Math.abs(d.rateAfterPromo - apr) >= 0.005) {
        await sql`UPDATE debts SET rate_after_promo = ${apr}, updated_at = now() WHERE id = ${d.id} AND user_id = ${userId}`;
      }
    } else if (d.ratePeriod !== 'annual_nominal' || Math.abs(d.rate - apr) >= 0.005) {
      await sql`
        UPDATE debts SET rate = ${apr}, rate_period = 'annual_nominal', updated_at = now()
         WHERE id = ${d.id} AND user_id = ${userId}
      `;
    }
  }

  const base = tramos[0];
  const ultimos = ultimosDeLaTarjeta(tramos);
  for (const n of input.nuevos) {
    const conPromo = n.promoEndsOn !== null;
    const creada = await createDebt(
      userId,
      {
        name: n.name || nombreDeSaldoNuevo(ultimos, conPromo),
        kind: 'credit_card',
        issuer: base.issuer,
        accountLast4: base.accountLast4,
        currency: base.currency,
        balance: n.balance,
        // Con promoción, su tasa es 0 y la del estado es la de después (que
        // empieza a correr sola al caducar).
        rate: conPromo ? 0 : n.apr,
        ratePeriod: 'annual_nominal',
        strategy: 'minimum',
        minPercent: 1,
        promoEndsOn: n.promoEndsOn,
        rateAfterPromo: conPromo ? n.apr : null,
        statementDay: base.statementDay,
        dueDay: diaDeVencimiento(tramos) ?? undefined,
        businessShare: base.businessShare,
        note: nota,
      },
      now,
    );
    // El saldo nuevo existe desde el cierre, no desde hoy: así el siguiente
    // cuadre no lo cuenta como cargo posterior y el interés corre desde el día
    // siguiente al cierre, como en el banco.
    const desde = cuando.toISOString();
    await sql`
      UPDATE debts SET card_group = ${cardGroup}::uuid, card_group_manual = false,
             opened_at = ${desde}, last_accrual_at = ${desde}, updated_at = now()
       WHERE id = ${creada.id} AND user_id = ${userId}
    `;
    await sql`UPDATE debt_movements SET occurred_at = ${desde} WHERE debt_id = ${creada.id} AND user_id = ${userId}`;
  }

  // El estado manda también en los días: todos los tramos cierran y vencen
  // cuando dice. Un tramo con el vencimiento mal apuntado proponía otra fecha
  // en el cuadre y avisaba tarde del pago. Solo se toca el día que no cuadra
  // con la fecha (ver `diaDelEstado`), así un cierre en febrero no le cambia
  // el 31 a una tarjeta que cierra los 31.
  const diaCierre = diaDelEstado(input.closingDate);
  await sql`
    UPDATE debts SET statement_day = ${diaCierre.dia}::int, updated_at = now()
     WHERE user_id = ${userId} AND card_group = ${cardGroup}::uuid AND status = 'active'
       AND (statement_day IS NULL OR LEAST(statement_day, ${diaCierre.ultimo}::int) <> ${diaCierre.dia}::int)
  `;
  if (input.dueDate) {
    const diaVence = diaDelEstado(input.dueDate);
    await sql`
      UPDATE debts SET due_day = ${diaVence.dia}::int, updated_at = now()
       WHERE user_id = ${userId} AND card_group = ${cardGroup}::uuid AND status = 'active'
         AND (due_day IS NULL OR LEAST(due_day, ${diaVence.ultimo}::int) <> ${diaVence.dia}::int)
    `;
  }

  const nuevoSaldo = round2(
    input.tramos.reduce((sum, t) => sum + t.balance, 0) + input.nuevos.reduce((sum, n) => sum + n.balance, 0),
  );
  await sql`
    INSERT INTO card_statements (card_group, user_id, closing_date, minimum_due, due_date, new_balance, interest_charged)
    VALUES (${cardGroup}::uuid, ${userId}, ${input.closingDate}, ${round2(input.minimumDue)}, ${input.dueDate}, ${nuevoSaldo}, ${input.interestCharged ?? null})
    ON CONFLICT (card_group, closing_date) DO UPDATE
      SET minimum_due = EXCLUDED.minimum_due,
          due_date = EXCLUDED.due_date,
          new_balance = EXCLUDED.new_balance,
          -- Repetir el cuadre sin copiar el interés no borra el que ya estaba.
          interest_charged = COALESCE(EXCLUDED.interest_charged, card_statements.interest_charged),
          created_at = now()
  `;

  return { ok: true, snapshot: await listDebts(userId, now) };
}

export interface RegisterChargeInput {
  amount: number;
  kind?: Extract<MovementKind, 'charge' | 'fee' | 'adjustment'>;
  note?: string | null;
  occurredAt?: Date;
}

/** Asienta un consumo nuevo, una comisión o un ajuste manual. */
export async function registerCharge(
  userId: string,
  debtId: string,
  input: RegisterChargeInput,
  now: Date = new Date(),
): Promise<DebtWithProjection | null> {
  await ensureDebtSchema();
  const rows = await sql`SELECT id FROM debts WHERE id = ${debtId} AND user_id = ${userId} LIMIT 1`;
  if (rows.length === 0) return null;

  const kind = input.kind ?? 'charge';
  // Los ajustes pueden ser negativos (para corregir de menos); el resto no.
  const amount = kind === 'adjustment' ? round2(num(input.amount)) : round2(safeAmount(input.amount));
  const before = await ledgerTotals(debtId);
  const after = round2(Math.max(0, before.balance + amount));

  await sql`
    INSERT INTO debt_movements
      (debt_id, user_id, kind, amount, principal_part, balance_before, balance_after, note, occurred_at)
    VALUES (
      ${debtId}, ${userId}, ${kind}, ${amount}, ${kind === 'charge' ? amount : 0},
      ${before.balance}, ${after}, ${input.note ?? null}, ${(input.occurredAt ?? now).toISOString()}
    )
  `;

  // Un consumo nuevo también sube el capital de referencia del progreso.
  if (kind === 'charge' && amount > 0) {
    await sql`UPDATE debts SET original_amount = original_amount + ${amount} WHERE id = ${debtId}`;
  }

  await recomputeBalance(debtId);
  await resnapshotLedger(debtId);
  return getDebt(userId, debtId, now);
}

export interface UpdateMovementInput {
  amount?: number;
  note?: string | null;
  occurredAt?: Date;
}

/**
 * Reescribe los saldos que cada fila guarda como foto del momento.
 *
 * `balance_before` / `balance_after` son un retrato del saldo cuando se asentó
 * la fila. En un libro que solo crece eso es cierto para siempre, pero aquí se
 * puede BORRAR --y ahora editar-- una fila del medio, y a partir de ahí todas
 * las de después guardan un saldo que no existió nunca.
 *
 * Nadie las pinta hoy, así que el fallo era invisible; pero son datos que
 * viajan al cliente, y un dato guardado que miente acaba enseñándose. Recorrer
 * el libro en orden y reescribirlas cuesta una consulta por deuda, y las deudas
 * tienen decenas de movimientos, no miles.
 */
async function resnapshotLedger(debtId: string): Promise<void> {
  const rows = await sql`
    SELECT id, kind, amount FROM debt_movements
    WHERE debt_id = ${debtId} ORDER BY occurred_at ASC, created_at ASC
  `;
  let saldo = 0;
  for (const r of rows as Record<string, unknown>[]) {
    const antes = saldo;
    const importe = num(r.amount);
    saldo = round2(Math.max(0, String(r.kind) === 'payment' ? antes - importe : antes + importe));
    await sql`
      UPDATE debt_movements SET balance_before = ${antes}, balance_after = ${saldo}
      WHERE id = ${String(r.id)}
    `;
  }
}

/**
 * Corrige un movimiento ya asentado, en su sitio.
 *
 * Antes solo se podía borrar y volver a crearlo. Esa vuelta pierde la fecha
 * original, cambia el orden del historial y deja la deuda descuadrada en el
 * hueco entre las dos acciones --si el usuario se distrae, el dinero se fue--.
 * La regla que decía «nada se edita, corregir es añadir un movimiento» ya la
 * rompía la propia papelera: si el libro fuera inmutable, no habría botón de
 * borrar.
 *
 * Un ABONO no se puede cambiar solo de importe: su reparto entre comisiones,
 * interés y capital depende de lo que se debía de cada cosa. Se recalcula con
 * el mismo `allocatePayment` de siempre, sobre los totales SIN este abono --de
 * ahí que se le sumen sus propias partes antes de repartir.
 */
export async function updateMovement(
  userId: string,
  debtId: string,
  movementId: string,
  input: UpdateMovementInput,
  now: Date = new Date(),
): Promise<DebtWithProjection | null> {
  await ensureDebtSchema();
  const found = await sql`
    SELECT * FROM debt_movements
    WHERE id = ${movementId} AND debt_id = ${debtId} AND user_id = ${userId} LIMIT 1
  `;
  if (found.length === 0) return null;
  const actual = mapMovement(found[0] as Record<string, unknown>);

  // Los ajustes pueden ser negativos (corrigen de menos); el resto, nunca.
  const importe =
    input.amount === undefined
      ? actual.amount
      : actual.kind === 'adjustment'
        ? round2(num(input.amount))
        : round2(safeAmount(input.amount));
  const nota = input.note === undefined ? actual.note : (input.note?.trim() || null);
  const cuando = input.occurredAt ? input.occurredAt.toISOString() : actual.occurredAt;

  if (actual.kind === 'payment') {
    const totals = await ledgerTotals(debtId);
    // Los totales SIN este abono: lo que había que pagar antes de aplicarlo.
    const interesDebido = round2(totals.interestOwed + actual.interestPart);
    const comisionesDebidas = round2(totals.feesOwed + actual.feesPart);
    const capitalDebido = round2(
      Math.max(0, totals.balance + actual.amount - interesDebido - comisionesDebidas),
    );
    const split = allocatePayment({
      balance: capitalDebido,
      accruedInterest: interesDebido,
      pendingFees: comisionesDebidas,
      payment: importe,
    });
    const aplicado = round2(split.fees + split.interest + split.principal);
    await sql`
      UPDATE debt_movements SET
        amount = ${aplicado}, interest_part = ${split.interest},
        principal_part = ${split.principal}, fees_part = ${split.fees},
        note = ${nota}, occurred_at = ${cuando}, period_key = ${toPeriodKey(new Date(cuando))}
      WHERE id = ${movementId}
    `;
  } else {
    await sql`
      UPDATE debt_movements SET
        amount = ${importe},
        principal_part = ${actual.kind === 'charge' ? importe : 0},
        note = ${nota}, occurred_at = ${cuando}
      WHERE id = ${movementId}
    `;
    // Un consumo tambien mueve el capital de referencia del progreso, igual que
    // al crearlo y al borrarlo.
    if (actual.kind === 'charge') {
      await sql`
        UPDATE debts
        SET original_amount = GREATEST(0, original_amount - ${actual.amount} + ${importe})
        WHERE id = ${debtId}
      `;
    }
  }

  await recomputeBalance(debtId);
  await resnapshotLedger(debtId);
  return getDebt(userId, debtId, now);
}

/**
 * Borra un movimiento y recalcula. Es la forma de deshacer un error: como el
 * saldo se deriva del libro, quitar la fila deja todo consistente sin tocar
 * ningún total a mano.
 */
export async function deleteMovement(
  userId: string,
  debtId: string,
  movementId: string,
  now: Date = new Date(),
): Promise<DebtWithProjection | null> {
  await ensureDebtSchema();
  const deleted = await sql`
    DELETE FROM debt_movements
    WHERE id = ${movementId} AND debt_id = ${debtId} AND user_id = ${userId}
    RETURNING id, kind, amount
  `;
  if (deleted.length === 0) return null;

  const row = deleted[0] as Record<string, unknown>;
  if (String(row.kind) === 'charge') {
    await sql`
      UPDATE debts SET original_amount = GREATEST(0, original_amount - ${num(row.amount)})
      WHERE id = ${debtId}
    `;
  }

  await recomputeBalance(debtId);
  await resnapshotLedger(debtId);
  return getDebt(userId, debtId, now);
}
