/**
 * dinero-movimientos.ts — los movimientos uno por uno, y lo que sale de ellos.
 *
 * Detrás de cada cifra de «Mi dinero» tiene que haber una lista que la
 * explique. Las categorías, los cobros repetidos y las gráficas se calculan
 * todos de esta misma lista.
 *
 * Módulo PURO: se prueba en dinero-movimientos.test.ts.
 */
import { categoria, mesAnteriorA, normalizarCategoria, sumarDias, diasEntre, type GastoDelMes, type Grafica } from '@/lib/dinero';

const centavos = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface Movimiento {
  /** El del ticket, pago o movimiento. Un ticket repartido en tipos lo repite. */
  id: string;
  origen: 'compra' | 'recibo' | 'interes' | 'abono' | 'ingreso';
  /** YYYY-MM-DD */
  dia: string;
  lugar: string;
  categoria: string;
  monto: number;
  negocio: number;
  /** Un abono a una deuda se enseña, pero no es gasto: ya lo fue la compra. */
  tipo: 'gasto' | 'entro' | 'abono';
}

/** Dónde se corrige cada uno. */
export function hrefDe(m: Pick<Movimiento, 'origen' | 'id'>): string {
  if (m.origen === 'compra') return `/shopping-trips/${m.id}`;
  return { recibo: '/payments', interes: '/debts', abono: '/debts', ingreso: '/plan' }[m.origen];
}

export function gastosDelMes(movs: readonly Movimiento[]): GastoDelMes[] {
  const por = new Map<string, GastoDelMes>();
  for (const m of movs) {
    if (m.tipo !== 'gasto') continue;
    const mes = m.dia.slice(0, 7);
    const clave = `${mes}|${m.categoria}`;
    const f = por.get(clave) ?? { mes, categoria: m.categoria, total: 0, negocio: 0 };
    f.total = centavos(f.total + m.monto);
    f.negocio = centavos(f.negocio + m.negocio);
    por.set(clave, f);
  }
  return [...por.values()];
}

/** Sin mayúsculas ni acentos: «farmacia» encuentra «Farmacía». */
export const plano = (s: string) => s.normalize('NFD').replaceAll(/\p{Diacritic}/gu, '').toLowerCase().trim();

export interface Filtro {
  texto?: string;
  mes?: string;
  categoria?: string;
  tipo?: Movimiento['tipo'];
}

export function filtrar(movs: readonly Movimiento[], f: Filtro): Movimiento[] {
  const texto = plano(f.texto ?? '');
  return movs.filter(
    (m) =>
      (!f.tipo || m.tipo === f.tipo) &&
      (!f.mes || m.dia.startsWith(f.mes)) &&
      (!f.categoria || normalizarCategoria(m.categoria) === f.categoria) &&
      (!texto || plano(`${m.lugar} ${categoria(m.categoria).nombre} ${m.monto.toFixed(2)}`).includes(texto)),
  );
}

export interface Repetido {
  id: string;
  lugar: string;
  monto: number;
  dias: [string, string];
  href: string;
}

/**
 * El mismo sitio y el mismo importe con dos días o menos entre medias.
 *
 * Solo lo de los últimos 45 días y desde $5: dos cafés de $3 no son un error,
 * y uno de hace un año ya no se reclama. Un interés no se cobra «dos veces»
 * —una tarjeta tiene varios saldos— así que no entra.
 */
export function repetidos(movs: readonly Movimiento[], hoy: string): Repetido[] {
  const desde = sumarDias(hoy, -45);
  // Un ticket repartido en tipos son varias filas: se comparan enteros.
  const enteros = new Map<string, Movimiento>();
  for (const m of movs) {
    if (m.dia < desde || (m.origen !== 'compra' && m.origen !== 'recibo')) continue;
    const previo = enteros.get(m.id);
    enteros.set(m.id, previo ? { ...previo, monto: centavos(previo.monto + m.monto) } : m);
  }
  const lista = [...enteros.values()].filter((m) => m.monto >= 5).sort((a, b) => a.dia.localeCompare(b.dia));
  const out: Repetido[] = [];
  const ultimo = new Map<string, Movimiento>();
  for (const m of lista) {
    const clave = `${m.origen}|${plano(m.lugar)}|${m.monto}`;
    const antes = ultimo.get(clave);
    if (antes && diasEntre(antes.dia, m.dia) <= 2) {
      out.push({ id: m.id, lugar: m.lugar, monto: m.monto, dias: [antes.dia, m.dia], href: hrefDe(m) });
    }
    ultimo.set(clave, m);
  }
  return out;
}

// ─── Gráficas ─────────────────────────────────────────────────────────────────

export interface Punto {
  /** YYYY-MM, el lunes de la semana (YYYY-MM-DD), o el nombre. */
  etiqueta: string;
  valor: number;
}

/** Cuántas barras se leen de un vistazo. En un reparto, el resto va junto. */
const TOPE_DE_BARRAS = 8;
const TOPE_DE_SEMANAS = 12;

const lunes = (dia: string) => sumarDias(dia, -((new Date(`${dia}T12:00:00Z`).getUTCDay() + 6) % 7));

/** Los puntos de una gráfica fijada, con lo apuntado hasta hoy. */
export function calcular(g: Grafica, movs: readonly Movimiento[], hoy: string): Punto[] {
  const meses = [hoy.slice(0, 7)];
  while (meses.length < g.meses) meses.unshift(mesAnteriorA(meses[0]));
  const lista = filtrar(movs, { tipo: g.mira, categoria: g.categoria, texto: g.buscar }).filter((m) => m.dia.slice(0, 7) >= meses[0] && m.dia <= hoy);
  const por = new Map<string, number>();
  const sumar = (k: string, n: number) => por.set(k, (por.get(k) ?? 0) + n);

  if (g.por === 'mes' || g.por === 'semana') {
    // Los huecos cuentan: una semana sin gastar es un cero, no una barra menos.
    const claves = [...meses];
    if (g.por === 'semana') {
      claves.length = 0;
      for (let l = lunes(hoy); l.slice(0, 7) >= meses[0] && claves.length < TOPE_DE_SEMANAS; l = sumarDias(l, -7)) claves.unshift(l);
      if (claves.length === 0) claves.push(lunes(hoy));
    }
    for (const m of lista) sumar(g.por === 'mes' ? m.dia.slice(0, 7) : lunes(m.dia), m.monto);
    return claves.map((k) => ({ etiqueta: k, valor: centavos(por.get(k) ?? 0) }));
  }

  for (const m of lista) sumar(g.por === 'lugar' ? m.lugar : categoria(m.categoria).nombre, m.monto);
  const filas = [...por.entries()].map(([etiqueta, valor]) => ({ etiqueta, valor: centavos(valor) })).sort((a, b) => b.valor - a.valor);
  if (filas.length <= TOPE_DE_BARRAS) return filas;
  const resto = filas.slice(TOPE_DE_BARRAS - 1);
  return [...filas.slice(0, TOPE_DE_BARRAS - 1), { etiqueta: `Lo demás (${resto.length})`, valor: centavos(resto.reduce((n, f) => n + f.valor, 0)) }];
}
