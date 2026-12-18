/**
 * ahorro-ui.ts — las palabras y fechas del ahorro, en un solo sitio.
 *
 * La tarjeta y sus dos hojas dicen las mismas fechas y la misma frase del
 * cuadre: con una copia en cada una, acababan diciéndolo distinto.
 */
import type { Cuadre } from '@/lib/ahorro';
import { fmtMoney } from './finance-ui';

const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];
const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

const numeroDelMes = (fecha: string) => Number(fecha.slice(5, 7));

/** «noviembre» de «2026-11» o «2026-11-04». */
export function nombreDelMes(fecha: string): string {
  return MESES[numeroDelMes(fecha) - 1] ?? fecha;
}

/** «nov» de «2026-11». */
export function mesCorto(fecha: string): string {
  return MESES_CORTOS[numeroDelMes(fecha) - 1] ?? fecha;
}

/** «Noviembre 2026»: el título de la hoja de un mes. */
export function tituloDelMes(mes: string): string {
  const nombre = nombreDelMes(mes);
  return `${nombre.charAt(0).toUpperCase()}${nombre.slice(1)} ${mes.slice(0, 4)}`;
}

/** «desde agosto», o «desde agosto de 2025» si no es de este año. */
export function desdeElMes(mes: string, hoy: string): string {
  return mes.slice(0, 4) === hoy.slice(0, 4)
    ? `desde ${nombreDelMes(mes)}`
    : `desde ${nombreDelMes(mes)} de ${mes.slice(0, 4)}`;
}

/** «12 dic», o «12 dic 25» si no es de este año. */
export function fechaCorta(dia: string, hoy: string): string {
  const base = `${Number(dia.slice(8, 10))} ${mesCorto(dia)}`;
  return dia.slice(0, 4) === hoy.slice(0, 4) ? base : `${base} ${dia.slice(2, 4)}`;
}

/**
 * Lo que dice un cuadre, en una línea.
 *
 * Por debajo de medio dólar se da por cuadrado: el redondeo de los tickets no
 * es dinero que se escapó.
 */
export function fraseDelCuadre(c: Cuadre, hoy: string): { emoji: string; texto: string } {
  const entre = `del ${fechaCorta(c.desde, hoy)} al ${fechaCorta(c.hasta, hoy)}`;
  if (c.diferencia <= -0.5) {
    return { emoji: '💸', texto: `Se escaparon ${fmtMoney(-c.diferencia)} ${entre}` };
  }
  if (c.diferencia >= 0.5) {
    return { emoji: '✨', texto: `Tienes ${fmtMoney(c.diferencia)} más de lo que la app vio ${entre}` };
  }
  return { emoji: '✅', texto: `Cuadra con lo que la app vio ${entre}` };
}

/** «$1,234» con su signo cuando es negativo: «−$80». */
export function conSigno(n: number): string {
  return n < 0 ? `−${fmtMoney(-n)}` : fmtMoney(n);
}
