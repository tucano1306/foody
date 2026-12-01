/**
 * apartar-al-dia.ts — lo que cuesta cada pago por día: lo que cuesta al mes
 * entre los días del mes.
 *
 * El dueño lo pidió así: «una simple división de la cantidad del pago
 * dividido por los días del mes, como para saber cuánto necesito hacer
 * diario». Sale en cada tarjeta de Pagos y, sumado, en «Al día»
 * (SumaAlDia.tsx), separable en lo personal y lo del negocio.
 *
 * La primera versión (#206) era otra cuenta: repartía el recibo, más lo
 * atrasado, entre los días que faltaban para el cobro. La cifra cambiaba cada
 * día, desaparecía al pagar y no se podía sumar con la de los otros pagos,
 * porque cada una dividía entre días distintos. El dueño quería un dato fijo
 * del recibo, como su importe.
 *
 * - Los días son los del mes en curso en el calendario de la app: diciembre
 *   31, noviembre 30, febrero 28 o 29. Todos los pagos se dividen entre lo
 *   mismo, y así el total es la suma de lo que dicen las tarjetas.
 * - Lo que cuesta al mes es el importe o, si se cobra cada 2, 3, 6 o 12 meses,
 *   su parte mensual (`monthlyCost`, la que la tarjeta ya enseña como «Son
 *   $80.00 al mes»). Un seguro de $480 cada seis meses no pide $480 ÷ 31 al
 *   día.
 * - Se redondea al centavo más cercano, como una calculadora, porque así lo
 *   comprueba el dueño: $250.20 ÷ 31 = 8.07, no 8.08. La versión anterior
 *   redondeaba hacia arriba porque prometía llegar a una meta; esta solo
 *   informa.
 *
 * Módulo PURO: sin React. Se prueba en apartar-al-dia.test.ts.
 */

import { diaDeHoy } from './app-time';
import { normalizeShare, splitAmount, summarizeByScope, type ScopeFilter, type ScopeSummary } from './expense-scope';
import { monthlyCost, normalizeFrequency, type PaymentFrequency } from './payment-frequency';

/** Días del mes en curso en el calendario de la app (Miami): de 28 a 31. */
export function diasDelMes(ahora: Date = new Date()): number {
  const { year, month } = diaDeHoy(ahora);
  // `month` va de 1 a 12: como índice de Date.UTC (de 0 a 11) ya apunta al
  // mes siguiente, y su día 0 es el último de este.
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export interface AlDia {
  /** Lo que el recibo cuesta al mes. */
  readonly alMes: number;
  /** `alMes` entre los días del mes, al centavo. */
  readonly porDia: number;
  /** Entre cuántos días se dividió. */
  readonly dias: number;
}

/**
 * `null` cuando no hay nada que dividir: un importe que no es positivo (un
 * variable sin estimar) o unos días que no son un mes.
 */
export function alDia(importe: number, frecuencia: unknown, dias: number): AlDia | null {
  if (!Number.isInteger(dias) || dias < 1) return null;
  const alMes = monthlyCost(importe, normalizeFrequency(frecuencia));
  if (alMes <= 0) return null;
  // Entre centavos enteros: en coma flotante 4.35 × 100 es 434.99999999999994,
  // y un cociente que cae justo en medio centavo podía redondear al revés.
  const centavos = Math.round(alMes * 100);
  return { alMes, porDia: Math.round(centavos / dias) / 100, dias };
}

/** Lo que hace falta de un pago para ponerlo en la suma. */
export interface PagoAlDia {
  readonly id: string;
  readonly name: string;
  readonly category: string | null;
  readonly amount: number;
  readonly frequency?: unknown;
  readonly isVariableAmount?: boolean;
  readonly businessShare?: number;
}

export interface LineaAlDia extends AlDia {
  readonly id: string;
  readonly name: string;
  readonly category: string | null;
  readonly frecuencia: PaymentFrequency;
  /** Importe estimado: la cifra lleva su «≈». */
  readonly variable: boolean;
  /** % del negocio, ya normalizado. */
  readonly businessShare: number;
}

/**
 * Una línea por cada pago que cuesta algo, de la más cara a la más barata:
 * lo que más pesa en el día se ve primero.
 */
export function lineasAlDia(pagos: readonly PagoAlDia[], dias: number): LineaAlDia[] {
  const lineas: LineaAlDia[] = [];
  for (const p of pagos) {
    const cuenta = alDia(p.amount, p.frequency, dias);
    if (!cuenta) continue;
    lineas.push({
      ...cuenta,
      id: p.id,
      name: p.name,
      category: p.category,
      frecuencia: normalizeFrequency(p.frequency),
      variable: Boolean(p.isVariableAmount),
      businessShare: normalizeShare(p.businessShare ?? 0),
    });
  }
  return lineas.sort((a, b) => b.porDia - a.porDia || a.name.localeCompare(b.name, 'es'));
}

/**
 * Lo que pone una línea en la vista elegida: entera en «Todo» y, en
 * «Personal» o «Negocio», su parte. Con el mismo `splitAmount` que los
 * totales de `resumenAlDia`, para que la columna sume lo que dice el total.
 */
export function porDiaEn(linea: LineaAlDia, ambito: ScopeFilter): number {
  if (ambito === 'all') return linea.porDia;
  const parte = splitAmount(linea.porDia, linea.businessShare);
  return ambito === 'business' ? parte.business : parte.personal;
}

/**
 * Los tres totales al día: todo, lo personal y lo del negocio. Suman las
 * cifras ya redondeadas de cada línea, las que se ven, y no la división del
 * total: si no, la suma hecha a mano con lo que dicen las tarjetas podía
 * salir un centavo distinta.
 */
export function resumenAlDia(lineas: readonly LineaAlDia[]): ScopeSummary {
  return summarizeByScope(
    lineas.map((l) => ({ id: l.id, name: l.name, amount: l.porDia, businessShare: l.businessShare })),
  );
}

/** El total de la vista elegida. */
export function totalAlDia(resumen: ScopeSummary, ambito: ScopeFilter): number {
  if (ambito === 'personal') return resumen.personal;
  if (ambito === 'business') return resumen.business;
  return resumen.total;
}
