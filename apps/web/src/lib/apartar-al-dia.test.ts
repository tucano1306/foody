import { describe, expect, it } from 'vitest';
import { apartarAlDia } from './apartar-al-dia';

/**
 * «Cuánto tengo que hacer diariamente para llegar a la meta de cada una.»
 *
 * Importes inventados: este repo es público.
 */
describe('apartarAlDia', () => {
  it('reparte la meta entre los días que quedan', () => {
    expect(apartarAlDia(300.1, 0, 2)).toEqual({ porDia: 150.05, meta: 300.1, dias: 2 });
  });

  it('cuenta en centavos: la coma flotante no le suma un centavo', () => {
    // 300.10 ÷ 2 × 100 = 15005.000000000002 en coma flotante; hacia arriba
    // eso pedía $150.06.
    expect(apartarAlDia(300.1, 0, 2)?.porDia).toBe(150.05);
  });

  it('redondea hacia arriba: con la cifra que dice, se llega', () => {
    const r = apartarAlDia(18.1, 0, 30);
    expect(r?.porDia).toBe(0.61);
    // Con $0.60, el redondeo al más cercano, se quedaba en $18.00.
    expect(60 * 30).toBeLessThan(1810);
  });

  it('nunca se queda corta y nunca pide un centavo de más', () => {
    for (let centavos = 1; centavos <= 250_000; centavos += 997) {
      for (let dias = 1; dias <= 366; dias += 7) {
        const r = apartarAlDia(centavos / 100, 0, dias);
        const porDia = Math.round((r?.porDia ?? 0) * 100);
        expect(porDia * dias).toBeGreaterThanOrEqual(centavos);
        expect((porDia - 1) * dias).toBeLessThan(centavos);
      }
    }
  });

  it('lo que quedó sin pagar entra en la meta, como en el aviso de lo acumulado', () => {
    expect(apartarAlDia(18.1, 1, 30)).toEqual({ porDia: 1.21, meta: 36.2, dias: 30 });
    expect(apartarAlDia(18.1, 2, 30)).toEqual({ porDia: 1.81, meta: 54.3, dias: 30 });
  });

  it('con un día queda, hace falta todo ese día', () => {
    expect(apartarAlDia(300.1, 0, 1)?.porDia).toBe(300.1);
  });

  it('si vence hoy o ya venció no hay días que repartir', () => {
    expect(apartarAlDia(300.1, 0, 0)).toBeNull();
    expect(apartarAlDia(300.1, 1, -3)).toBeNull();
  });

  it('sin un importe positivo no hay meta', () => {
    expect(apartarAlDia(0, 0, 5)).toBeNull();
    expect(apartarAlDia(-40, 0, 5)).toBeNull();
    expect(apartarAlDia(Number.NaN, 0, 5)).toBeNull();
  });

  it('un dato raro no inventa cifras', () => {
    // Atrasados negativos o ilegibles cuentan como ninguno.
    expect(apartarAlDia(300.1, -2, 2)?.meta).toBe(300.1);
    expect(apartarAlDia(300.1, Number.NaN, 2)?.meta).toBe(300.1);
    // Días con decimales se cuentan por lo bajo: la cifra sale mayor, no corta.
    expect(apartarAlDia(300.1, 0, 2.7)?.dias).toBe(2);
    expect(apartarAlDia(300.1, 0, Number.POSITIVE_INFINITY)).toBeNull();
  });
});
