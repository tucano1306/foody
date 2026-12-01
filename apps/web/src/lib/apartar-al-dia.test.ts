import { describe, expect, it } from 'vitest';
import { matchesFilter, type ScopeFilter } from './expense-scope';
import { alDia, diasDelMes, lineasAlDia, porDiaEn, resumenAlDia, totalAlDia, type PagoAlDia } from './apartar-al-dia';

/**
 * «Una simple división de la cantidad del pago dividido por los días del mes,
 * como para saber cuánto necesito hacer diario.»
 *
 * Importes inventados: este repo es público. Lo esperado se calcula aparte,
 * en centavos enteros, sin pasar por el módulo.
 */

/** Redondeo al centavo más cercano con enteros: el de una calculadora. */
const calculadora = (centavos: number, dias: number) => Math.floor((2 * centavos + dias) / (2 * dias));

describe('diasDelMes', () => {
  it('los del mes en curso: 31, 30, 28 o 29', () => {
    expect(diasDelMes(new Date('2026-12-15T17:00:00Z'))).toBe(31);
    expect(diasDelMes(new Date('2026-11-15T17:00:00Z'))).toBe(30);
    expect(diasDelMes(new Date('2027-02-15T17:00:00Z'))).toBe(28);
    expect(diasDelMes(new Date('2028-02-15T17:00:00Z'))).toBe(29);
  });

  it('en el calendario de Miami: a las 22:00 del 30 de noviembre allí, en UTC ya es diciembre', () => {
    expect(diasDelMes(new Date('2026-12-01T03:00:00Z'))).toBe(30);
    expect(diasDelMes(new Date('2026-12-01T05:00:00Z'))).toBe(31);
  });
});

describe('alDia', () => {
  it('el importe entre los días del mes', () => {
    expect(alDia(1240, 'monthly', 31)).toEqual({ alMes: 1240, porDia: 40, dias: 31 });
    expect(alDia(612.3, 'monthly', 30)).toEqual({ alMes: 612.3, porDia: 20.41, dias: 30 });
  });

  it('al centavo más cercano, como una calculadora', () => {
    expect(alDia(250.2, 'monthly', 31)?.porDia).toBe(8.07); // 8.0709…: no 8.08
    expect(alDia(400.1, 'monthly', 30)?.porDia).toBe(13.34); // 13.3366…
  });

  it('el mismo recibo da otra cifra según el mes: es la división, no una cuota fija', () => {
    expect(alDia(310, 'monthly', 31)?.porDia).toBe(10);
    expect(alDia(310, 'monthly', 30)?.porDia).toBe(10.33);
    expect(alDia(310, 'monthly', 28)?.porDia).toBe(11.07);
  });

  it('sin frecuencia (un pago de antes de que existiera) cuenta como mensual', () => {
    expect(alDia(1240, undefined, 31)?.porDia).toBe(40);
  });

  it('lo de cada varios meses, por su parte mensual', () => {
    // $480 cada 6 meses = $80 al mes; 8000 ¢ ÷ 31 = 258.06 → $2.58.
    expect(alDia(480, 'semiannual', 31)).toEqual({ alMes: 80, porDia: 2.58, dias: 31 });
    // $365 al año = $30.42 al mes; 3042 ¢ ÷ 30 = 101.4 → $1.01.
    expect(alDia(365, 'annual', 30)).toEqual({ alMes: 30.42, porDia: 1.01, dias: 30 });
  });

  it('nada que dividir: un importe sin estimar o unos días que no son un mes', () => {
    expect(alDia(0, 'monthly', 31)).toBeNull();
    expect(alDia(-5, 'monthly', 31)).toBeNull();
    expect(alDia(Number.NaN, 'monthly', 31)).toBeNull();
    expect(alDia(100, 'monthly', 0)).toBeNull();
    expect(alDia(100, 'monthly', 30.5)).toBeNull();
  });

  it('la coma flotante nunca mueve el redondeo', () => {
    for (let centavos = 1; centavos <= 400_000; centavos += 37) {
      for (let dias = 28; dias <= 31; dias++) {
        const r = alDia(centavos / 100, 'monthly', dias);
        expect(Math.round((r?.porDia ?? 0) * 100)).toBe(calculadora(centavos, dias));
      }
    }
  });
});

describe('la suma de todos los pagos', () => {
  const PAGOS: PagoAlDia[] = [
    { id: 'a', name: 'Hipoteca', category: 'rent', amount: 1240, frequency: 'monthly', businessShare: 0 },
    { id: 'b', name: 'Mantenimiento', category: 'other', amount: 612.3, businessShare: 0 },
    { id: 'c', name: 'Local', category: 'rent', amount: 930, businessShare: 100 },
    { id: 'd', name: 'Celular', category: 'phone', amount: 134.38, businessShare: 60 },
    { id: 'e', name: 'Seguro del carro', category: 'insurance', amount: 480, frequency: 'semiannual', businessShare: 0 },
    { id: 'f', name: 'Luz', category: 'utilities', amount: 0, isVariableAmount: true, businessShare: 0 },
  ];

  it('una línea por pago que cuesta algo, la más cara primero', () => {
    // ¢: 124000/31 = 4000 · 93000/31 = 3000 · 61230/31 = 1975.16 · 13438/31 = 433.48 · 8000/31 = 258.06
    expect(lineasAlDia(PAGOS, 31).map((l) => [l.name, l.porDia])).toEqual([
      ['Hipoteca', 40],
      ['Local', 30],
      ['Mantenimiento', 19.75],
      ['Celular', 4.33],
      ['Seguro del carro', 2.58],
    ]);
  });

  it('suma las cifras que se ven, y separa lo personal de lo del negocio', () => {
    const resumen = resumenAlDia(lineasAlDia(PAGOS, 31));
    // Celular al 60 % de negocio: $2.60 del negocio y $1.73 personal.
    expect(totalAlDia(resumen, 'all')).toBe(96.66); // 40 + 30 + 19.75 + 4.33 + 2.58
    expect(totalAlDia(resumen, 'personal')).toBe(64.06); // 40 + 19.75 + 1.73 + 2.58
    expect(totalAlDia(resumen, 'business')).toBe(32.6); // 30 + 2.60
  });

  it('cada vista enseña su parte de un pago mixto', () => {
    const celular = lineasAlDia(PAGOS, 31).find((l) => l.name === 'Celular')!;
    expect(porDiaEn(celular, 'all')).toBe(4.33);
    expect(porDiaEn(celular, 'business')).toBe(2.6);
    expect(porDiaEn(celular, 'personal')).toBe(1.73);
  });

  it('en cada vista, la columna suma lo que dice el total, centavo a centavo', () => {
    const muchos: PagoAlDia[] = Array.from({ length: 40 }, (_, i) => ({
      id: `p${i}`,
      name: `Pago ${i}`,
      category: null,
      amount: (i * 7919) % 150_000 / 100 + 1,
      frequency: i % 5 === 0 ? 'quarterly' : 'monthly',
      businessShare: [0, 100, 35, 50, 0, 72.5][i % 6],
    }));
    const lineas = lineasAlDia(muchos, 31);
    const resumen = resumenAlDia(lineas);
    for (const ambito of ['all', 'personal', 'business'] as ScopeFilter[]) {
      const columna = lineas
        .filter((l) => matchesFilter(l.businessShare, ambito))
        .reduce((suma, l) => suma + Math.round(porDiaEn(l, ambito) * 100), 0);
      expect(columna).toBe(Math.round(totalAlDia(resumen, ambito) * 100));
    }
  });
});
