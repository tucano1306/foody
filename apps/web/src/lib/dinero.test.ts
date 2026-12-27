import { describe, expect, it } from 'vitest';
import {
  avisos, celdaCsv, dineroAMano, fondoDeEmergencia, gastoPorCategoria, gastoPorMes, leerCuenta, leerGrafica, leerPagina,
  leerTopes, loQueViene, pensarGasto, proximoDia, resumenDelAnio, subidas, usoDelCredito,
  type GastoDelMes, type TarjetaVista,
} from './dinero';

const g = (mes: string, categoria: string, total: number, negocio = 0): GastoDelMes => ({ mes, categoria, total, negocio });
const tarjeta = (t: Partial<TarjetaVista> = {}): TarjetaVista => ({
  id: 't1', nombre: 'Tarjeta 2741', saldo: 900, limite: 2000, interesMes: 10, apr: 22, falta: 40, vence: '2026-06-20',
  estimado: false, enUnRecibo: false, esTarjeta: true, sinCuadrar: null, promos: [], ...t,
});
const recibo = (r = {}) => ({ id: 'r1', name: 'Luz', amount: 80, chargeAmount: 80, nextChargeOn: '2026-06-15', missedMonths: 0, accumulatedDebt: 0, ...r });

describe('gasto', () => {
  const gastos = [g('2026-06', 'grocery', 60), g('2026-06', 'recibo:rent', 140, 40), g('2026-05', 'grocery', 90), g('2026-06', 'recibo:rarisima', 10)];
  it('ordena por categoría, con el mes anterior al lado', () => {
    const l = gastoPorCategoria(gastos, '2026-06');
    expect(l.map((x) => x.categoria)).toEqual(['recibo:rent', 'grocery', 'recibo:other']);
    expect(l[1]).toMatchObject({ total: 60, anterior: 90 });
  });
  it('sin el negocio, su parte no cuenta', () => {
    expect(gastoPorCategoria(gastos, '2026-06', 'personal')[0].total).toBe(100);
  });
  it('cruza el año al contar meses', () => {
    expect(gastoPorMes([g('2025-12', 'grocery', 5)], '2026-01', 3)).toEqual([
      { mes: '2025-11', total: 0 }, { mes: '2025-12', total: 5 }, { mes: '2026-01', total: 0 },
    ]);
  });
});

describe('cobros fijos', () => {
  const r = (pagado: number[], variable = false) => ({
    id: 'x', nombre: 'Internet', categoria: 'internet', mensual: 50, cargo: 50, variable,
    pagado: pagado.map((monto, i) => ({ dia: `2026-0${i + 1}-01`, monto })),
  });
  it('avisa de una subida de verdad, no de centavos ni de la luz', () => {
    expect(subidas([r([50, 50, 58])])).toEqual([{ id: 'x', nombre: 'Internet', antes: 50, ahora: 58 }]);
    expect(subidas([r([50, 50.4])])).toEqual([]);
    expect(subidas([r([50, 90], true)])).toEqual([]);
  });
});

describe('lo que viene', () => {
  const hoy = '2026-06-10';
  it('pone lo atrasado delante y después por fecha', () => {
    const v = loQueViene([recibo(), recibo({ id: 'r2', name: 'Agua', nextChargeOn: '2026-08-01', missedMonths: 1, accumulatedDebt: 30 })], [tarjeta()], hoy);
    expect(v.map((x) => [x.nombre, x.atrasado])).toEqual([['Agua', true], ['Luz', false], ['Tarjeta 2741', false]]);
  });
  it('un mínimo cubierto o que ya cobra un recibo no se repite', () => {
    expect(loQueViene([], [tarjeta({ falta: 0 }), tarjeta({ enUnRecibo: true })], hoy)).toEqual([]);
  });
  it('un semestral pide el cobro entero, no su parte del mes', () => {
    expect(loQueViene([recibo({ amount: 100, chargeAmount: 600 })], [], hoy)[0].monto).toBe(600);
  });
  it('el día 31 cae en el último día del mes', () => {
    expect(proximoDia(31, '2027-02-10')).toBe('2027-02-28');
    expect(proximoDia(5, '2026-12-10')).toBe('2027-01-05');
    expect(proximoDia(10, '2026-06-10')).toBe('2026-06-10');
  });
});

describe('pensar un gasto', () => {
  const base = { meses: 6, aMano: 1000, comprometido: 300, gastoDelMes: 800, apr: 24 };
  it('dice si cabe, si va justo o si no alcanza', () => {
    expect(pensarGasto({ ...base, monto: 200 }).veredicto).toBe('cabe');
    expect(pensarGasto({ ...base, monto: 500 }).veredicto).toBe('justo');
    expect(pensarGasto({ ...base, monto: 900 })).toMatchObject({ veredicto: 'no_cabe', queda: -200 });
  });
  it('el interés con tarjeta sale de la cuota fija', () => {
    // 1000 al 2 % mensual en 6 cuotas: 178.53 cada una.
    expect(pensarGasto({ ...base, monto: 1000 }).interesConTarjeta).toBeCloseTo(71.15, 1);
    expect(pensarGasto({ ...base, monto: 1000, apr: 0 }).interesConTarjeta).toBe(0);
  });
});

describe('fondo, crédito e impuestos', () => {
  it('va de escalón en escalón', () => {
    expect(fondoDeEmergencia(500, 1000)).toEqual({ meses: 0.5, siguiente: 1, faltan: 500 });
    expect(fondoDeEmergencia(7000, 1000)).toEqual({ meses: 7, siguiente: null, faltan: 0 });
  });
  it('el uso solo cuenta tarjetas con límite', () => {
    const u = usoDelCredito([tarjeta(), tarjeta({ id: 'b', nombre: 'Otra', limite: null }), tarjeta({ id: 'p', esTarjeta: false })]);
    expect(u.total).toMatchObject({ uso: 0.45, bajar: 300 });
    expect(u.sinLimite).toEqual(['Otra']);
  });
  it('del año, solo la parte del negocio', () => {
    const r = resumenDelAnio([g('2026-01', 'fuel', 100, 50), g('2026-03', 'fuel', 10, 10), g('2025-12', 'fuel', 9, 9), g('2026-02', 'grocery', 80)], '2026');
    expect(r).toEqual({ negocio: [{ categoria: 'fuel', total: 60 }], totalNegocio: 60 });
  });
  it('el CSV no deja colar fórmulas', () => {
    expect(celdaCsv('=SUM(A1)')).toBe('"\'=SUM(A1)"');
    expect(celdaCsv('Taller "Sol"')).toBe('"Taller ""Sol"""');
  });
});

describe('avisos', () => {
  const hoy = '2026-06-10';
  const nada = { hoy, vencimientos: [], tarjetas: [], subidas: [], gastos: [], aMano: null };
  it('sin nada que decir, no dice nada', () => expect(avisos(nada)).toEqual([]));
  it('avisa si la semana pide más de lo que hay', () => {
    const vencimientos = loQueViene([recibo()], [], hoy);
    expect(avisos({ ...nada, vencimientos, aMano: 50 })[0].titulo).toBe('Esta semana faltan $30');
    expect(avisos({ ...nada, vencimientos, aMano: 500 })).toEqual([]);
  });
  it('avisa del fin del 0 % y del estado sin copiar', () => {
    const t = tarjeta({ sinCuadrar: '2026-06-05', promos: [{ saldo: 800, fin: '2026-06-30', interesMes: 15 }] });
    expect(avisos({ ...nada, tarjetas: [t] }).map((a) => a.id)).toEqual(['promo:t1:2026-06-30', 'cuadrar:t1']);
  });
  it('un gasto fuera de lo normal se compara con los tres meses cerrados', () => {
    const antes = ['2026-03', '2026-04', '2026-05'].map((m) => g(m, 'dining', 60));
    expect(avisos({ ...nada, gastos: [...antes, g('2026-06', 'dining', 150)] })[0].id).toBe('mas:dining');
    expect(avisos({ ...nada, gastos: [...antes, g('2026-06', 'dining', 80)] })).toEqual([]);
  });
});

describe('lo que llega del formulario', () => {
  it('cuentas', () => {
    expect(leerCuenta({ nombre: ' Cheques ', tipo: 'corriente', saldo: -5.005 })).toMatchObject({ nombre: 'Cheques', tipo: 'corriente' });
    expect(leerCuenta({ nombre: 'x', tipo: 'otra', saldo: 1 })).toHaveProperty('error');
    expect(leerCuenta({ nombre: 'x', tipo: 'ahorro', saldo: '1' })).toHaveProperty('error');
    expect(leerCuenta(null)).toHaveProperty('error');
  });
  it('objetivos y topes: solo lo que existe', () => {
    expect(leerPagina(['deudas', 'cuentas', 'deudas', 'x', 3])).toEqual(['deudas', 'cuentas']);
    expect(leerTopes({ dining: 50, grocery: 10, inventada: 5, fuel: -1 })).toEqual({ dining: 50 });
  });
  it('una inversión no es dinero a mano', () => {
    expect(dineroAMano([{ tipo: 'corriente', saldo: 10 }, { tipo: 'inversion', saldo: 90 }])).toBe(10);
  });
});

describe('leerGrafica', () => {
  const receta = { titulo: ' Comida ', mira: 'gasto', por: 'mes', meses: 6, categoria: 'dining' };
  it('se queda con lo que entiende', () => {
    expect(leerGrafica({ ...receta, categoria: 'inventada', meses: 99, otro: 1 })).toMatchObject({ titulo: 'Comida', meses: 24 });
    expect(leerGrafica({ ...receta, categoria: 'inventada' })).not.toHaveProperty('categoria');
    expect(leerGrafica({ ...receta, por: 'hora' })).toBeNull();
    expect(leerGrafica(null)).toBeNull();
  });
  it('la misma receta no se fija dos veces, y sobrevive a guardarse', () => {
    const p = leerPagina([receta, 'deudas', { ...receta, titulo: 'Otra vez' }]);
    expect(p).toHaveLength(2);
    expect(leerPagina(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });
});

it('un cobro repetido sale en los avisos con sus dos días', () => {
  const [a] = avisos({ hoy: '2026-06-10', vencimientos: [], tarjetas: [], subidas: [], gastos: [], aMano: null, repetidos: [{ id: 'r', lugar: 'Norte', monto: 54.2, dias: ['2026-06-08', '2026-06-09'], href: '/x' }] });
  expect(a).toMatchObject({ titulo: '¿Norte dos veces?', href: '/x' });
  expect(a.detalle).toContain('el 8/6 y el 9/6');
});
