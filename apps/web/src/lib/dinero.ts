/**
 * dinero.ts — las cuentas de «Mi dinero».
 *
 * El dueño pidió en Foody lo que ofrecen las secciones de finanzas personales
 * que se conectan al banco, pero SIN conectarse: cuentas, en qué se va el
 * dinero, qué se cobra solo, qué viene, avisos y ayuda para decidir. Todo sale
 * de lo que ya se apunta en la app; no se adivina nada que no esté.
 *
 * Módulo PURO: sin SQL ni React. Se prueba en dinero.test.ts.
 */

const centavos = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const suma = (ns: readonly number[]) => centavos(ns.reduce((a, b) => a + b, 0));

// ─── Objetivos ────────────────────────────────────────────────────────────────

export interface Objetivo {
  readonly id: string;
  readonly emoji: string;
  readonly texto: string;
  /** El título del bloque que responde a ese objetivo. */
  readonly bloque: string;
}

/** En qué se puede trabajar. El orden es el de la pantalla, hasta que se cambie. */
export const OBJETIVOS = [
  { id: 'cuentas', emoji: '🏦', texto: 'Tener todas mis cuentas a la vista', bloque: 'Tus cuentas' },
  { id: 'gasto', emoji: '📊', texto: 'Saber en qué se va mi dinero', bloque: 'En qué se va' },
  { id: 'recurrentes', emoji: '🔁', texto: 'Encontrar cobros fijos que recortar', bloque: 'Lo que se cobra solo' },
  { id: 'recibos', emoji: '📅', texto: 'Adelantarme a lo que viene', bloque: 'Lo que viene' },
  { id: 'presupuesto', emoji: '🥧', texto: 'Ponerme un presupuesto', bloque: 'Tu presupuesto' },
  { id: 'gasto_grande', emoji: '🤔', texto: 'Pensar un gasto grande', bloque: '¿Me lo puedo permitir?' },
  { id: 'emergencia', emoji: '🛟', texto: 'Ahorrar para emergencias', bloque: 'Tu fondo de emergencia' },
  { id: 'compra', emoji: '🎯', texto: 'Ahorrar para algo grande', bloque: 'Para lo que ahorras' },
  { id: 'deudas', emoji: '💳', texto: 'Salir de deudas', bloque: 'Salir de deudas' },
  { id: 'ingresos', emoji: '📈', texto: 'Organizarme con cobros variables', bloque: 'Lo que entra y lo que sale' },
  { id: 'credito', emoji: '🧭', texto: 'Cuidar mi crédito', bloque: 'Tu crédito' },
  { id: 'impuestos', emoji: '🧾', texto: 'Prepararme para los impuestos', bloque: 'Para los impuestos' },
] as const satisfies readonly Objetivo[];

export type ObjetivoId = (typeof OBJETIVOS)[number]['id'];
const IDS = new Set<string>(OBJETIVOS.map((o) => o.id));

// ─── La página ────────────────────────────────────────────────────────────────

/**
 * Una gráfica que Claude propone en el chat y el usuario fija en su página.
 *
 * Se guarda la RECETA, no los números: cada vez que se abre se calcula con lo
 * apuntado hasta hoy. Así no envejece, y las cifras las hace la app y no la IA.
 */
export interface Grafica {
  id: string;
  titulo: string;
  /** Qué suma: lo gastado, los cheques que entraron o los abonos a deudas. */
  mira: 'gasto' | 'entro' | 'abono';
  por: 'mes' | 'semana' | 'categoria' | 'lugar';
  /** Cuántos meses atrás, contando este. */
  meses: number;
  categoria?: string;
  /** Texto que ha de llevar el sitio: «publix». */
  buscar?: string;
}

/** Lo que hay en la página, en su orden: un bloque de la app o una gráfica fijada. */
export type Pieza = ObjetivoId | Grafica;

const MAX_GRAFICAS = 12;
const uno = <T extends string>(v: unknown, de: readonly T[]): T | null => de.find((x) => x === v) ?? null;

/** La receta, si se entiende. Llega de una IA o de la red: no se da nada por bueno. */
export function leerGrafica(v: unknown): Grafica | null {
  if (!v || typeof v !== 'object') return null;
  const g = v as Record<string, unknown>;
  const mira = uno(g.mira, ['gasto', 'entro', 'abono'] as const);
  const por = uno(g.por, ['mes', 'semana', 'categoria', 'lugar'] as const);
  const titulo = typeof g.titulo === 'string' ? g.titulo.trim().slice(0, 60) : '';
  if (!mira || !por || !titulo) return null;
  const meses = typeof g.meses === 'number' && Number.isFinite(g.meses) ? Math.min(24, Math.max(1, Math.round(g.meses))) : 6;
  const categoriaId = typeof g.categoria === 'string' && g.categoria in CATEGORIAS ? g.categoria : undefined;
  const buscar = typeof g.buscar === 'string' && g.buscar.trim() ? g.buscar.trim().slice(0, 60) : undefined;
  // El id sale de la receta: fijar dos veces la misma no la repite.
  const id = `g:${[mira, por, meses, categoriaId ?? '', buscar?.toLowerCase() ?? ''].join(':')}`;
  return { id, titulo, mira, por, meses, ...(categoriaId ? { categoria: categoriaId } : {}), ...(buscar ? { buscar } : {}) };
}

export const idDePieza = (p: Pieza): string => (typeof p === 'string' ? p : p.id);

/** Las piezas que existen, sin repetir y en el orden en que se pusieron. */
export function leerPagina(v: unknown): Pieza[] {
  if (!Array.isArray(v)) return [];
  const out: Pieza[] = [];
  const vistas = new Set<string>();
  let graficas = 0;
  for (const x of v) {
    const p = typeof x === 'string' ? (IDS.has(x) ? (x as ObjetivoId) : null) : leerGrafica(x);
    if (!p || vistas.has(idDePieza(p))) continue;
    if (typeof p !== 'string' && ++graficas > MAX_GRAFICAS) continue;
    vistas.add(idDePieza(p));
    out.push(p);
  }
  return out;
}

// ─── Cuentas ──────────────────────────────────────────────────────────────────

export type TipoDeCuenta = 'corriente' | 'ahorro' | 'efectivo' | 'inversion';
export const TIPOS_DE_CUENTA: readonly { id: TipoDeCuenta; emoji: string; nombre: string }[] = [
  { id: 'corriente', emoji: '🏦', nombre: 'Corriente' },
  { id: 'ahorro', emoji: '🐷', nombre: 'Ahorro' },
  { id: 'efectivo', emoji: '💵', nombre: 'Efectivo' },
  { id: 'inversion', emoji: '🌱', nombre: 'Inversión' },
];

export interface Cuenta {
  id: string;
  nombre: string;
  tipo: TipoDeCuenta;
  saldo: number;
  /** Cuándo se apuntó, YYYY-MM-DD: un saldo a mano envejece y hay que decirlo. */
  actualizada: string;
}

export function leerCuenta(body: unknown): { nombre: string; tipo: TipoDeCuenta; saldo: number } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const nombre = typeof b.nombre === 'string' ? b.nombre.trim().slice(0, 80) : '';
  if (!nombre) return { error: 'Ponle un nombre a la cuenta' };
  const tipo = TIPOS_DE_CUENTA.find((t) => t.id === b.tipo)?.id;
  if (!tipo) return { error: 'Elige qué tipo de cuenta es' };
  const saldo = typeof b.saldo === 'number' ? b.saldo : Number.NaN;
  // Negativo vale: una cuenta corriente puede estar en descubierto.
  if (!Number.isFinite(saldo) || Math.abs(saldo) >= 100_000_000) return { error: 'Escribe cuánto hay en la cuenta' };
  return { nombre, tipo, saldo: centavos(saldo) };
}

/** Lo que se puede gastar ya. Una inversión es tuya, pero no paga el recibo de mañana. */
export function dineroAMano(cuentas: readonly Pick<Cuenta, 'tipo' | 'saldo'>[]): number {
  return suma(cuentas.filter((c) => c.tipo !== 'inversion').map((c) => c.saldo));
}

// ─── En qué se va ─────────────────────────────────────────────────────────────

/** Lo gastado en un mes en una categoría. `negocio` es la parte del negocio. */
export interface GastoDelMes {
  /** YYYY-MM */
  mes: string;
  categoria: string;
  total: number;
  negocio: number;
}

const CATEGORIAS: Readonly<Record<string, { emoji: string; nombre: string }>> = {
  grocery: { emoji: '🛒', nombre: 'Súper' },
  dining: { emoji: '🍔', nombre: 'Comida fuera' },
  pharmacy: { emoji: '💊', nombre: 'Farmacia y salud' },
  fuel: { emoji: '⛽', nombre: 'Gasolina y transporte' },
  home: { emoji: '🔧', nombre: 'Hogar y ferretería' },
  other: { emoji: '🧾', nombre: 'Otros gastos' },
  'recibo:rent': { emoji: '🏠', nombre: 'Vivienda' },
  'recibo:utilities': { emoji: '💡', nombre: 'Servicios' },
  'recibo:internet': { emoji: '🌐', nombre: 'Internet' },
  'recibo:phone': { emoji: '📞', nombre: 'Teléfono' },
  'recibo:streaming': { emoji: '🎬', nombre: 'Streaming' },
  'recibo:subscriptions': { emoji: '📱', nombre: 'Suscripciones' },
  'recibo:insurance': { emoji: '🛡️', nombre: 'Seguros' },
  intereses: { emoji: '📈', nombre: 'Intereses y cargos' },
  abono: { emoji: '💳', nombre: 'Abonos a deudas' },
  ingreso: { emoji: '💵', nombre: 'Ingresos' },
};

export function categoria(id: string): { emoji: string; nombre: string } {
  return CATEGORIAS[id] ?? (id.startsWith('recibo:') ? { emoji: '💰', nombre: 'Otros recibos' } : CATEGORIAS.other);
}

/** Las categorías de recibo que la app no conoce se juntan en una. */
export function normalizarCategoria(id: string): string {
  return id in CATEGORIAS ? id : id.startsWith('recibo:') ? 'recibo:other' : 'other';
}

export interface LineaDeGasto {
  categoria: string;
  total: number;
  /** Lo del mes anterior, entero. */
  anterior: number;
  /** 0–1 del total del mes. */
  parte: number;
}

export type Ambito = 'todo' | 'personal';
const delAmbito = (g: GastoDelMes, a: Ambito) => (a === 'personal' ? g.total - g.negocio : g.total);

export function mesAnteriorA(mes: string): string {
  const [y, m] = mes.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

export function gastoPorCategoria(gastos: readonly GastoDelMes[], mes: string, ambito: Ambito = 'todo'): LineaDeGasto[] {
  const antes = mesAnteriorA(mes);
  const por = new Map<string, { total: number; anterior: number }>();
  for (const g of gastos) {
    if (g.mes !== mes && g.mes !== antes) continue;
    const id = normalizarCategoria(g.categoria);
    const fila = por.get(id) ?? { total: 0, anterior: 0 };
    fila[g.mes === mes ? 'total' : 'anterior'] += delAmbito(g, ambito);
    por.set(id, fila);
  }
  const total = [...por.values()].reduce((s, f) => s + f.total, 0);
  return [...por.entries()]
    .map(([id, f]) => ({
      categoria: id,
      total: centavos(f.total),
      anterior: centavos(f.anterior),
      parte: total > 0 ? f.total / total : 0,
    }))
    .filter((f) => f.total > 0)
    .sort((a, b) => b.total - a.total);
}

/** El total de cada uno de los últimos `n` meses, del más viejo al más nuevo. */
export function gastoPorMes(gastos: readonly GastoDelMes[], hasta: string, n = 6, ambito: Ambito = 'todo'): { mes: string; total: number }[] {
  const meses = [hasta];
  while (meses.length < n) meses.unshift(mesAnteriorA(meses[0]));
  return meses.map((mes) => ({ mes, total: suma(gastos.filter((g) => g.mes === mes).map((g) => delAmbito(g, ambito))) }));
}

// ─── Cobros fijos ─────────────────────────────────────────────────────────────

export interface Recurrente {
  id: string;
  nombre: string;
  /** Categoría del recibo, sin prefijo. */
  categoria: string;
  /** Lo que cuesta al mes, aunque se cobre cada seis. */
  mensual: number;
  /** Lo que se cobra cada vez. */
  cargo: number;
  /** El importe cambia cada mes (la luz): que suba no es una noticia. */
  variable: boolean;
  /** Lo que se pagó cada vez, del más viejo al más nuevo. */
  pagado: { dia: string; monto: number }[];
}

export interface Subida {
  id: string;
  nombre: string;
  antes: number;
  ahora: number;
}

/**
 * Los cobros fijos que subieron: el último pago contra el anterior.
 *
 * Con un mínimo de $1 y del 2 %: el redondeo de unos centavos no es una
 * subida. Los de importe variable no entran, porque cambian siempre.
 */
export function subidas(recurrentes: readonly Recurrente[]): Subida[] {
  const out: Subida[] = [];
  for (const r of recurrentes) {
    if (r.variable || r.pagado.length < 2) continue;
    const [antes, ahora] = r.pagado.slice(-2).map((p) => p.monto);
    if (antes > 0 && ahora - antes >= 1 && (ahora - antes) / antes >= 0.02) {
      out.push({ id: r.id, nombre: r.nombre, antes, ahora });
    }
  }
  return out.sort((a, b) => b.ahora - b.antes - (a.ahora - a.antes));
}

/** Lo que se puede cancelar con una llamada, frente a lo que no (la casa, la luz). */
export function sePuedeRecortar(categoriaDelRecibo: string): boolean {
  return ['subscriptions', 'streaming', 'phone', 'internet', 'insurance'].includes(categoriaDelRecibo);
}

// ─── Lo que viene ─────────────────────────────────────────────────────────────

export interface Vencimiento {
  id: string;
  tipo: 'recibo' | 'tarjeta';
  nombre: string;
  /** YYYY-MM-DD. */
  dia: string;
  monto: number;
  /** El importe es una estimación, no lo que dijo el banco. */
  estimado: boolean;
  /** Ya pasó el día y no consta pagado. */
  atrasado: boolean;
}

export interface TarjetaVista {
  /** `card_group`, o el id de la deuda suelta. */
  id: string;
  nombre: string;
  saldo: number;
  limite: number | null;
  /** Lo que cobra al mes, a la tasa de hoy. */
  interesMes: number;
  /** La tasa anual más alta que está cobrando o cobrará (para financiar un gasto). */
  apr: number;
  /** Lo que falta del mínimo de este ciclo. */
  falta: number;
  vence: string | null;
  estimado: boolean;
  /** La cuota ya la cobra un recibo de Pagos: ese dinero ya sale allí. */
  enUnRecibo: boolean;
  esTarjeta: boolean;
  /** Cerró un estado que aún no se ha copiado: YYYY-MM-DD. */
  sinCuadrar: string | null;
  /** Lo que está al 0 % y cuándo empieza a cobrar. */
  promos: { saldo: number; fin: string; interesMes: number }[];
}

export function sumarDias(dia: string, n: number): string {
  return new Date(Date.parse(`${dia}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export function diasEntre(desde: string, hasta: string): number {
  return Math.round((Date.parse(`${hasta}T12:00:00Z`) - Date.parse(`${desde}T12:00:00Z`)) / 86_400_000);
}

/** La próxima vez que toca un día del mes, hoy incluido. */
export function proximoDia(diaDelMes: number, hoy: string): string {
  const [y, m, d] = hoy.split('-').map(Number);
  const en = (yy: number, mm: number) => {
    const ultimo = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    return `${yy}-${String(mm).padStart(2, '0')}-${String(Math.min(Math.max(1, diaDelMes), ultimo)).padStart(2, '0')}`;
  };
  const este = en(y, m);
  return Number(este.slice(8)) >= d ? este : en(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1);
}

/** Recibos y mínimos de los próximos `dias`, con lo atrasado delante. */
export function loQueViene(
  recibos: readonly {
    id: string;
    name: string;
    amount: number;
    chargeAmount?: number;
    nextChargeOn?: string | null;
    missedMonths: number;
    accumulatedDebt: number;
  }[],
  tarjetas: readonly TarjetaVista[],
  hoy: string,
  dias = 30,
): Vencimiento[] {
  const tope = sumarDias(hoy, dias);
  const out: Vencimiento[] = [];
  for (const r of recibos) {
    const base = { tipo: 'recibo' as const, nombre: r.name, estimado: false };
    if (r.missedMonths > 0 && r.accumulatedDebt > 0) {
      out.push({ ...base, id: `${r.id}:atraso`, dia: hoy, monto: centavos(r.accumulatedDebt), atrasado: true });
    }
    if (r.nextChargeOn && r.nextChargeOn >= hoy && r.nextChargeOn <= tope) {
      out.push({ ...base, id: r.id, dia: r.nextChargeOn, monto: centavos(r.chargeAmount ?? r.amount), atrasado: false });
    }
  }
  for (const t of tarjetas) {
    if (t.enUnRecibo || t.falta <= 0 || !t.vence || t.vence > tope) continue;
    out.push({
      id: t.id, tipo: 'tarjeta', nombre: t.nombre, dia: t.vence < hoy ? hoy : t.vence,
      monto: t.falta, estimado: t.estimado, atrasado: t.vence < hoy,
    });
  }
  return out.sort((a, b) => Number(b.atrasado) - Number(a.atrasado) || a.dia.localeCompare(b.dia) || b.monto - a.monto);
}

// ─── Presupuesto por categoría ────────────────────────────────────────────────

export type Topes = Readonly<Record<string, number>>;

/** El tope del súper vive en Presupuesto, y aquí no se guarda otra copia. */
export function leerTopes(v: unknown): Record<string, number> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(v)) {
    if (k in CATEGORIAS && k !== 'grocery' && typeof n === 'number' && Number.isFinite(n) && n > 0 && n < 10_000_000) out[k] = centavos(n);
  }
  return out;
}

/** Las categorías a las que se puede poner tope. Un recibo o un interés no se eligen gastar. */
export const CATEGORIAS_CON_TOPE = ['dining', 'fuel', 'pharmacy', 'home', 'other'] as const;

// ─── Un gasto grande ──────────────────────────────────────────────────────────

export interface GastoGrande {
  /** Lo que queda a mano tras pagarlo y cubrir lo que vence este mes. */
  queda: number;
  veredicto: 'cabe' | 'justo' | 'no_cabe';
  /** Lo que habría que apartar al mes para pagarlo en `meses` sin deuda. */
  alMes: number;
  /** Lo que costaría de interés pagarlo con tarjeta en esos meses. */
  interesConTarjeta: number;
}

/**
 * «¿Me lo puedo permitir?», con lo que hay a mano y lo que ya está comprometido.
 *
 * `justo` es que cabe pero deja menos de medio mes de gastos: se puede, y a la
 * primera avería toca tirar de tarjeta.
 */
export function pensarGasto(input: {
  monto: number;
  meses: number;
  aMano: number;
  comprometido: number;
  gastoDelMes: number;
  apr: number;
}): GastoGrande {
  const monto = Math.max(0, input.monto);
  const meses = Math.max(1, Math.round(input.meses));
  const queda = centavos(input.aMano - input.comprometido - monto);
  const r = Math.max(0, input.apr) / 1200;
  const cuota = r > 0 ? (monto * r) / (1 - (1 + r) ** -meses) : monto / meses;
  return {
    queda,
    veredicto: queda < 0 ? 'no_cabe' : queda < input.gastoDelMes / 2 ? 'justo' : 'cabe',
    alMes: centavos(monto / meses),
    interesConTarjeta: centavos(cuota * meses - monto),
  };
}

// ─── Fondo de emergencia ──────────────────────────────────────────────────────

/** Los escalones del fondo: uno para empezar, tres de margen, seis si el cobro varía. */
export const MESES_DE_FONDO = [1, 3, 6] as const;

export function fondoDeEmergencia(guardado: number, esencialAlMes: number) {
  const meses = esencialAlMes > 0 ? Math.max(0, guardado) / esencialAlMes : 0;
  const siguiente = MESES_DE_FONDO.find((m) => meses < m) ?? null;
  return {
    meses: Math.round(meses * 10) / 10,
    siguiente,
    faltan: siguiente === null ? 0 : centavos(siguiente * esencialAlMes - Math.max(0, guardado)),
  };
}

// ─── Crédito ──────────────────────────────────────────────────────────────────

/** Por encima de esta parte de la línea, el uso empieza a pesar en la nota. */
export const USO_SANO = 0.3;

export interface UsoDeLinea {
  id: string;
  nombre: string;
  uso: number;
  /** Lo que habría que bajar para quedar en el 30 %. */
  bajar: number;
}

export function usoDelCredito(tarjetas: readonly TarjetaVista[]): {
  total: UsoDeLinea | null;
  porTarjeta: UsoDeLinea[];
  sinLimite: string[];
} {
  const deCredito = tarjetas.filter((t) => t.esTarjeta);
  const con = deCredito.filter((t) => (t.limite ?? 0) > 0);
  const linea = (id: string, nombre: string, saldo: number, limite: number): UsoDeLinea => ({
    id, nombre, uso: saldo / limite, bajar: centavos(Math.max(0, saldo - limite * USO_SANO)),
  });
  return {
    total: con.length ? linea('total', 'En total', suma(con.map((t) => t.saldo)), suma(con.map((t) => t.limite ?? 0))) : null,
    porTarjeta: con.map((t) => linea(t.id, t.nombre, t.saldo, t.limite ?? 1)).sort((a, b) => b.uso - a.uso),
    sinLimite: deCredito.filter((t) => !((t.limite ?? 0) > 0)).map((t) => t.nombre),
  };
}

// ─── Impuestos ────────────────────────────────────────────────────────────────

export interface IngresoDelAnio {
  nombre: string;
  total: number;
  negocio: number;
}

export function resumenDelAnio(gastos: readonly GastoDelMes[], anio: string) {
  const por = new Map<string, number>();
  for (const g of gastos) {
    if (!g.mes.startsWith(anio) || g.negocio <= 0) continue;
    const id = normalizarCategoria(g.categoria);
    por.set(id, (por.get(id) ?? 0) + g.negocio);
  }
  const negocio = [...por.entries()].map(([id, total]) => ({ categoria: id, total: centavos(total) })).sort((a, b) => b.total - a.total);
  return { negocio, totalNegocio: suma(negocio.map((n) => n.total)) };
}

/** Una celda de CSV: con comillas, y sin que Excel ejecute un nombre que empiece por «=». */
export function celdaCsv(v: string | number): string {
  if (typeof v === 'number') return v.toFixed(2);
  const seguro = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${seguro.replaceAll('"', '""')}"`;
}

// ─── Avisos ───────────────────────────────────────────────────────────────────

export interface Aviso {
  id: string;
  emoji: string;
  titulo: string;
  detalle: string;
  href: string;
}

const usd = (n: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);

/** Cuántos avisos caben sin que dejen de leerse. */
export const AVISOS_A_LA_VISTA = 4;

/**
 * Lo que merece una mirada hoy, lo urgente primero.
 *
 * Una categoría se compara con la media de los tres meses CERRADOS de antes, y
 * solo se avisa si la pasa por la mitad y por $40: el gasto de todos los meses
 * no es un aviso, y con uno por semana nadie los lee.
 */
export function avisos(d: {
  hoy: string;
  vencimientos: readonly Vencimiento[];
  tarjetas: readonly TarjetaVista[];
  subidas: readonly Subida[];
  gastos: readonly GastoDelMes[];
  /** Lo que parece apuntado o cobrado dos veces. */
  repetidos?: readonly { id: string; lugar: string; monto: number; dias: [string, string]; href: string }[];
  aMano: number | null;
}): Aviso[] {
  const out: Aviso[] = [];
  const href = (t: Vencimiento['tipo']) => (t === 'recibo' ? '/payments' : '/debts');

  for (const v of d.vencimientos.filter((x) => x.atrasado)) {
    out.push({ id: `atraso:${v.id}`, emoji: '⏰', titulo: `${v.nombre} está atrasado`, detalle: `${usd(v.monto)} por pagar`, href: href(v.tipo) });
  }

  const semana = d.vencimientos.filter((v) => !v.atrasado && diasEntre(d.hoy, v.dia) <= 7);
  const pide = suma(semana.map((v) => v.monto));
  if (d.aMano !== null && semana.length > 0 && pide > d.aMano) {
    out.push({
      id: 'no-alcanza', emoji: '⚠️', titulo: `Esta semana faltan ${usd(centavos(pide - d.aMano))}`,
      detalle: `Vencen ${usd(pide)} y tienes ${usd(d.aMano)}`, href: '/plan',
    });
  }

  for (const t of d.tarjetas) {
    for (const p of t.promos) {
      const dias = diasEntre(d.hoy, p.fin);
      if (dias < 0 || dias > 60) continue;
      out.push({
        id: `promo:${t.id}:${p.fin}`, emoji: '⏳',
        titulo: dias === 0 ? `Hoy se acaba el 0 % de ${t.nombre}` : `El 0 % de ${t.nombre} se acaba en ${dias} ${dias === 1 ? 'día' : 'días'}`,
        detalle: `Si quedan ${usd(p.saldo)}, cobra unos ${usd(Math.round(p.interesMes))} al mes`, href: '/debts',
      });
    }
    if (t.sinCuadrar) {
      out.push({ id: `cuadrar:${t.id}`, emoji: '🧾', titulo: `${t.nombre} tiene estado nuevo`, detalle: 'Cópialo para ver el mínimo de verdad', href: '/debts' });
    }
  }

  for (const r of d.repetidos ?? []) {
    const [a, b] = r.dias.map((x) => `${Number(x.slice(8))}/${Number(x.slice(5, 7))}`);
    out.push({ id: `repetido:${r.id}`, emoji: '👯', titulo: `¿${r.lugar} dos veces?`, detalle: `${usd(r.monto)} ${a === b ? `dos veces el ${a}` : `el ${a} y el ${b}`}`, href: r.href });
  }

  for (const s of d.subidas) {
    out.push({ id: `subio:${s.id}`, emoji: '📈', titulo: `${s.nombre} subió ${usd(centavos(s.ahora - s.antes))}`, detalle: `De ${usd(s.antes)} a ${usd(s.ahora)}`, href: '/payments' });
  }

  const mes = d.hoy.slice(0, 7);
  const previos = [mesAnteriorA(mes)];
  while (previos.length < 3) previos.push(mesAnteriorA(previos[previos.length - 1]));
  for (const g of gastoPorCategoria(d.gastos, mes)) {
    // Los recibos tienen su propio aviso de subida.
    if (g.categoria.startsWith('recibo:')) continue;
    const media = suma(d.gastos.filter((x) => previos.includes(x.mes) && normalizarCategoria(x.categoria) === g.categoria).map((x) => x.total)) / 3;
    if (media > 0 && g.total > media * 1.5 && g.total - media >= 40) {
      const c = categoria(g.categoria);
      out.push({ id: `mas:${g.categoria}`, emoji: c.emoji, titulo: `Más de lo normal en ${c.nombre}`, detalle: `${usd(g.total)} este mes; lo normal son ${usd(Math.round(media))}`, href: '/shopping-trips' });
    }
  }
  return out;
}
