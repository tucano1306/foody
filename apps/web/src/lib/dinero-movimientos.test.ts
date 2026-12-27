import { describe, expect, it } from 'vitest';
import type { Grafica } from './dinero';
import { calcular, filtrar, gastosDelMes, repetidos, type Movimiento } from './dinero-movimientos';

const m = (dia: string, lugar: string, monto: number, x: Partial<Movimiento> = {}): Movimiento => ({
  id: `${dia}-${lugar}`, origen: 'compra', tipo: 'gasto', dia, lugar, categoria: 'grocery', monto, negocio: 0, ...x,
});
const HOY = '2026-06-10';

describe('movimientos', () => {
  it('el gasto del mes suma por categoría y no cuenta los abonos', () => {
    const g = gastosDelMes([m('2026-06-01', 'A', 10.1), m('2026-06-02', 'B', 20.2, { negocio: 5 }), m('2026-06-02', 'T', 99, { tipo: 'abono', origen: 'abono', categoria: 'abono' })]);
    expect(g).toEqual([{ mes: '2026-06', categoria: 'grocery', total: 30.3, negocio: 5 }]);
  });

  it('se busca sin acentos, por sitio, categoría o importe', () => {
    const l = [m('2026-06-01', 'Farmacía Sol', 12.5, { categoria: 'pharmacy' }), m('2026-06-01', 'Norte', 40)];
    expect(filtrar(l, { texto: 'farmacia' })).toHaveLength(1);
    expect(filtrar(l, { texto: '12.50' })).toHaveLength(1);
    expect(filtrar(l, { texto: 'súper' })[0].lugar).toBe('Norte');
  });

  it('avisa de lo que parece dos veces, y solo de eso', () => {
    const r = repetidos([
      m('2026-06-08', 'Norte', 54.2, { id: '1' }), m('2026-06-09', 'norte', 54.2, { id: '2' }),
      m('2026-06-01', 'Gas', 30, { id: '3' }), m('2026-06-08', 'Gas', 30, { id: '4' }), // una semana: es costumbre
      m('2026-06-09', 'Café', 3, { id: '5' }), m('2026-06-09', 'Café', 3, { id: '6' }), // calderilla
      m('2025-06-08', 'Viejo', 80, { id: '7' }), m('2025-06-08', 'Viejo', 80, { id: '8' }),
    ], HOY);
    expect(r).toEqual([{ id: '2', lugar: 'norte', monto: 54.2, dias: ['2026-06-08', '2026-06-09'], href: '/shopping-trips/2' }]);
  });

  it('un ticket repartido a partes iguales no es un repetido', () => {
    expect(repetidos([m(HOY, 'Norte', 20, { id: '1' }), m(HOY, 'Norte', 20, { id: '1', categoria: 'pharmacy' })], HOY)).toEqual([]);
  });
});

describe('calcular', () => {
  const g = (x: Partial<Grafica>): Grafica => ({ id: 'g', titulo: 't', mira: 'gasto', por: 'mes', meses: 3, ...x });
  it('por mes, los meses sin gasto son un cero', () => {
    expect(calcular(g({}), [m('2026-06-01', 'A', 10), m('2026-04-30', 'A', 5), m('2026-03-31', 'A', 99)], HOY)).toEqual([
      { etiqueta: '2026-04', valor: 5 }, { etiqueta: '2026-05', valor: 0 }, { etiqueta: '2026-06', valor: 10 },
    ]);
  });
  it('por semana, empieza en lunes', () => {
    const p = calcular(g({ por: 'semana', meses: 1 }), [m('2026-06-07', 'A', 7), m('2026-06-08', 'A', 8)], HOY);
    expect(p).toEqual([{ etiqueta: '2026-06-01', valor: 7 }, { etiqueta: '2026-06-08', valor: 8 }]);
  });
  it('a principio de mes la semana en curso sale igual', () => {
    expect(calcular(g({ por: 'semana', meses: 1 }), [m('2026-07-01', 'A', 4)], '2026-07-02')).toEqual([{ etiqueta: '2026-06-29', valor: 4 }]);
  });
  it('por sitio, los pequeños van juntos y no se pierde nada', () => {
    const p = calcular(g({ por: 'lugar', meses: 1 }), Array.from({ length: 12 }, (_, i) => m('2026-06-02', `S${i}`, i + 1)), HOY);
    expect(p).toHaveLength(8);
    expect(p.at(-1)?.etiqueta).toBe('Lo demás (5)');
    expect(p.reduce((n, x) => n + x.valor, 0)).toBe(78);
  });
});
