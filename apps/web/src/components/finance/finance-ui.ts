/**
 * finance-ui.ts — vocabulario visual del Plan Financiero.
 *
 * Una sola familia de color: azul pastel claro. El significado (meta en
 * riesgo, consejo crítico, deuda) NO se comunica con rojos ni verdes, sino con
 * la profundidad del azul, el emoji y el texto. Las cifras van en negro para
 * que sean lo único que destaque sobre el fondo claro.
 *
 * Esta sección NO cambia con el tema oscuro: las cifras son negras siempre
 * (decisión del usuario), así que las superficies tienen que seguir claras o
 * el negro quedaría ilegible. Por eso aquí no hay variantes `dark:`.
 */
import type { AdviceTone, CashFlow, Feasibility, GoalKind, IncomeFrequency } from '@/lib/finance-engine';

export const fmtMoney = (n: number, decimals = 0) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(n);

/** $1,234.56 solo cuando el decimal aporta (aportes, cuotas semanales). */
export const fmtMoneyFine = (n: number) => (Number.isInteger(n) ? fmtMoney(n) : fmtMoney(n, 2));

// ─── Tokens compartidos ───────────────────────────────────────────────────────

/** Cifras: negro absoluto, en cualquier tema. */
export const NUM = 'text-black';
/** Cifra secundaria (comparativas, totales de apoyo). */
export const NUM_SOFT = 'text-slate-700';
/** Texto de etiqueta sobre superficie azul pastel. */
export const LABEL = 'text-slate-600';
/** Superficie base de las tarjetas. */
export const CARD = 'bg-[var(--surface)] border border-[var(--line)]';
/** Encabezado degradado pastel. */
export const HEADER_GRADIENT = 'from-sky-100 to-blue-100';
/** Botón principal: el de toda la app (aurora con su brillo). Era un
 *  sky-500 plano, y en el Plan se veía de otra familia que el resto. */
export const BTN_PRIMARY = 'btn-primary';
/** Botón secundario sobre pastel. */
export const BTN_SOFT = 'bg-[var(--surface-2)] text-slate-800 hover:bg-[var(--surface-3)]';

const MONTHS_ES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

export function formatDateKey(key: string | null, short = false): string {
  if (!key) return 'Sin fecha';
  const [y, m, d] = key.split('-').map(Number);
  if (!y || !m || !d) return key;
  const mes = MONTHS_ES[m - 1] ?? '';
  return short ? `${d} ${mes.slice(0, 3)} ${String(y).slice(-2)}` : `${d} de ${mes} de ${y}`;
}

export interface KindMeta {
  label: string;
  emoji: string;
  gradient: string;
  chip: string;
  /** Color del anillo de progreso — todos en la gama azul. */
  ring: string;
}

const CHIP = 'bg-sky-100 text-slate-800';

export const KIND_META: Record<GoalKind, KindMeta> = {
  trip:      { label: 'Viaje',    emoji: '✈️', gradient: HEADER_GRADIENT, chip: CHIP, ring: '#7d93b0' },
  debt:      { label: 'Deuda',    emoji: '💳', gradient: HEADER_GRADIENT, chip: CHIP, ring: '#3f5f8a' },
  project:   { label: 'Proyecto', emoji: '🏗️', gradient: HEADER_GRADIENT, chip: CHIP, ring: '#56677f' },
  purchase:  { label: 'Compra',   emoji: '🛍️', gradient: HEADER_GRADIENT, chip: CHIP, ring: '#b3c1d3' },
  emergency: { label: 'Fondo',    emoji: '🛟', gradient: HEADER_GRADIENT, chip: CHIP, ring: '#8290a5' },
};

export interface FeasibilityMeta {
  label: string;
  icon: string;
  chip: string;
}

/** El estado lo dice el emoji y la palabra; el azul solo cambia de intensidad. */
export const FEASIBILITY_META: Record<Feasibility, FeasibilityMeta> = {
  done:     { label: 'Lograda',       icon: '🎉', chip: 'bg-sky-200 text-slate-900' },
  on_track: { label: 'En camino',     icon: '✅', chip: 'bg-sky-100 text-slate-800' },
  tight:    { label: 'Va justa',      icon: '🎯', chip: 'bg-blue-200 text-slate-900' },
  at_risk:  { label: 'En riesgo',     icon: '⚠️', chip: 'bg-blue-300 text-slate-900' },
  overdue:  { label: 'Fecha vencida', icon: '📅', chip: 'bg-blue-300 text-slate-900' },
  no_date:  { label: 'Sin fecha',     icon: '🗓️', chip: 'bg-sky-50 text-slate-600' },
};

/**
 * El cuadro del emoji de cada consejo: cuanto más urgente, más azul.
 *
 * Es la única marca de color de la gravedad —aquí no hay rojos ni verdes—, y
 * no va sola: la dicen también el orden de la lista y la frase del título.
 */
export const TONE_TILE: Record<AdviceTone, string> = {
  critical: 'bg-blue-200',
  warning: 'bg-sky-200',
  info: 'bg-sky-100',
  idea: 'bg-sky-100',
  good: 'bg-white',
};

/**
 * La palabra para lo que queda del mes tras lo que PIDE (`afterObligations`):
 * pagos fijos, super, otros gastos y los mínimos del banco.
 *
 * En negativo hay dos casos que no son el mismo. Con ingreso suelto, a mitad
 * de mes faltan cheques por llegar: «faltan por cobrar». Con sueldo fijo, el
 * mes no cierra: «te falta cada mes». La cabecera, «Tu mes» y la hoja de la
 * nota lo dicen con la misma palabra; con palabras distintas parecían tres
 * cifras diferentes.
 */
export function palabraDelResto(
  cash: Pick<CashFlow, 'afterObligations' | 'variableIncome'>,
  libre = 'Libre al mes',
): string {
  if (cash.afterObligations >= 0) return libre;
  return cash.variableIncome ? 'Faltan por cobrar' : 'Te falta cada mes';
}

export const FREQUENCY_LABEL: Record<IncomeFrequency, string> = {
  monthly: 'Mensual',
  biweekly: 'Quincenal',
  weekly: 'Semanal',
  yearly: 'Anual',
  ytd: 'Llevo este año',
  one_time: 'Una sola vez',
};


/** Anillo de salud: índigo intenso cuando va bien, lavanda apagada cuando no. */
export function healthColor(score: number): string {
  if (score >= 75) return 'var(--accent)';
  if (score >= 45) return '#6f89ad';
  return '#c5d0df';
}

export interface HealthTier {
  /** Nota mínima para estar en este escalón. */
  min: number;
  label: string;
  /** Qué significa estar aquí, en una frase. */
  meaning: string;
}

/**
 * La escala entera, de peor a mejor.
 *
 * Está aquí y no dentro de `healthLabel` porque la hoja de detalle la
 * ENSEÑA completa: saber que 71 es «Saludable» no dice nada si no se ve a
 * qué distancia queda el escalón de arriba. Una sola lista para la palabra
 * del anillo y para la escala dibujada.
 */
export const HEALTH_TIERS: readonly HealthTier[] = [
  { min: 0,  label: 'Delicada',  meaning: 'El mes no cierra o lo vencido pesa demasiado.' },
  { min: 45, label: 'Mejorable', meaning: 'Cubres el mes, pero queda poco margen libre.' },
  { min: 70, label: 'Saludable', meaning: 'Sobra dinero cada mes y las metas avanzan.' },
  { min: 85, label: 'Excelente', meaning: 'Margen holgado, nada vencido y metas a tiempo.' },
];

export function healthLabel(score: number): string {
  if (score <= 0) return 'Sin datos';
  return [...HEALTH_TIERS].reverse().find((t) => score >= t.min)?.label ?? 'Delicada';
}

/** Fecha de hoy en YYYY-MM-DD (hora local) para los <input type="date">. */
export function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
