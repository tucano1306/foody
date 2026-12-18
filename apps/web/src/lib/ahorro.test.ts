import { describe, expect, it } from 'vitest';
import type { IncomeSource } from '@/lib/finance-engine';
import {
  fijoDeLaFuente,
  fijosPorCongelar,
  mesesEntre,
  resumirAhorro,
  type DatosDeAhorro,
  type SalidaDelDia,
} from './ahorro';

// Cifras y nombres inventados: el repositorio es público.

function fuente(over: Partial<IncomeSource> & Pick<IncomeSource, 'id' | 'amount' | 'frequency'>): IncomeSource {
  return { name: 'Trabajo', isActive: true, note: null, businessShare: 0, receivedOn: null, asOf: null, ...over };
}

const sueldo = (over: Partial<IncomeSource> = {}) =>
  fuente({ id: 'sueldo', amount: 4000, frequency: 'monthly', receivedOn: '2026-08-03', ...over });

const cheque = (id: string, amount: number, receivedOn: string, over: Partial<IncomeSource> = {}) =>
  fuente({ id, amount, frequency: 'one_time', receivedOn, ...over });

const salida = (dia: string, tipo: SalidaDelDia['tipo'], total: number, over: Partial<SalidaDelDia> = {}): SalidaDelDia =>
  ({ dia, tipo, total, negocio: 0, conTarjeta: false, ...over });

const datos = (over: Partial<DatosDeAhorro> = {}): DatosDeAhorro =>
  ({ salidas: [], congelados: [], saldos: [], hoy: '2026-10-20', ...over });

const PERSONAL = { soloPersonal: true };
const COMPLETO = { soloPersonal: false };

describe('mesesEntre', () => {
  it('cruza el fin de año', () => {
    expect(mesesEntre('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
  });

  it('una fecha rota no da meses', () => {
    expect(mesesEntre('2026-13', '2027-02')).toEqual([]);
    expect(mesesEntre('2027-02', '2026-11')).toEqual([]);
  });
});

describe('lo que quedó cada mes', () => {
  it('entró menos salió, con súper, fuera, recibos y abonos', () => {
    const r = resumirAhorro(
      datos({
        salidas: [
          salida('2026-08-05', 'super', 400),
          salida('2026-08-09', 'fuera', 150),
          salida('2026-08-10', 'recibo', 900),
          salida('2026-08-20', 'tarjeta', 300),
          salida('2026-09-02', 'super', 350.5),
        ],
      }),
      [sueldo()],
      COMPLETO,
    );
    expect(r.desde).toBe('2026-08');
    expect(r.meses.map((m) => m.mes)).toEqual(['2026-08', '2026-09', '2026-10']);
    const [ago, sep, oct] = r.meses;
    expect(ago.entro).toBe(4000);
    expect(ago.salio).toEqual({ super: 400, fuera: 150, recibo: 900, tarjeta: 300 });
    expect(ago.salioTotal).toBe(1750);
    expect(ago.quedo).toBe(2250);
    expect(sep.quedo).toBe(3649.5);
    expect(oct.enCurso).toBe(true);
    expect(ago.enCurso).toBe(false);
    expect(r.acumulado).toBe(2250 + 3649.5 + 4000);
  });

  it('lo pagado con tarjeta no se resta: lo resta el abono', () => {
    const r = resumirAhorro(
      datos({
        salidas: [
          salida('2026-08-05', 'super', 200, { conTarjeta: true }),
          salida('2026-08-06', 'recibo', 60, { conTarjeta: true }),
          salida('2026-08-25', 'tarjeta', 260),
        ],
      }),
      [sueldo()],
      COMPLETO,
    );
    const ago = r.meses[0];
    expect(ago.salio.super).toBe(0);
    expect(ago.salio.recibo).toBe(0);
    expect(ago.conTarjeta).toBe(260);
    expect(ago.salioTotal).toBe(260);
    expect(ago.quedo).toBe(3740);
  });

  it('los cheques sueltos van a su mes; uno apagado no cuenta', () => {
    const r = resumirAhorro(
      datos({ hoy: '2026-11-10' }),
      [
        cheque('c1', 1200, '2026-09-17'),
        cheque('c2', 800, '2026-09-28'),
        cheque('c3', 500, '2026-10-16', { isActive: false }),
        cheque('c4', 950, '2026-11-06'),
      ],
      COMPLETO,
    );
    expect(r.desde).toBe('2026-09');
    expect(r.meses.map((m) => [m.mes, m.entro, m.sueltos])).toEqual([
      ['2026-09', 2000, 2000],
      ['2026-10', 0, 0],
      ['2026-11', 950, 950],
    ]);
  });

  it('empieza en el primer mes con ingresos: el gasto de antes no hace barras', () => {
    const r = resumirAhorro(
      datos({ salidas: [salida('2026-06-12', 'super', 80), salida('2026-07-03', 'fuera', 40)] }),
      [sueldo()],
      COMPLETO,
    );
    expect(r.meses[0].mes).toBe('2026-08');
    expect(r.acumulado).toBe(12000);
  });

  it('sin ingresos no hay historia', () => {
    const r = resumirAhorro(datos({ salidas: [salida('2026-10-01', 'super', 50)] }), [], COMPLETO);
    expect(r).toMatchObject({ desde: null, meses: [], acumulado: 0, promedio: null, tasa: null, deberiasTener: null });
  });

  it('un cheque con fecha futura no adelanta la historia más allá de hoy', () => {
    const r = resumirAhorro(datos(), [cheque('c1', 300, '2027-01-04')], COMPLETO);
    expect(r.desde).toBe('2026-10');
    expect(r.meses).toHaveLength(1);
    expect(r.meses[0].entro).toBe(0);
  });

  it('media y tasa salen de los meses cerrados, no del de hoy', () => {
    const r = resumirAhorro(
      datos({ salidas: [salida('2026-08-10', 'recibo', 1000), salida('2026-09-10', 'recibo', 3000), salida('2026-10-02', 'super', 3900)] }),
      [sueldo()],
      COMPLETO,
    );
    expect(r.promedio).toBe(2000); // (3000 + 1000) / 2
    expect(r.tasa).toBeCloseTo(4000 / 8000);
  });
});

describe('el ámbito', () => {
  it('lo personal descuenta la parte del negocio de lo que entra y de lo que sale', () => {
    const ingresos = [sueldo({ businessShare: 25 })];
    const d = datos({ salidas: [salida('2026-08-05', 'fuera', 100, { negocio: 40 })] });
    expect(resumirAhorro(d, ingresos, COMPLETO).meses[0]).toMatchObject({ entro: 4000, salioTotal: 100, quedo: 3900 });
    expect(resumirAhorro(d, ingresos, PERSONAL).meses[0]).toMatchObject({ entro: 3000, salioTotal: 60, quedo: 2940 });
  });
});

describe('el ingreso fijo congelado', () => {
  it('un mes cerrado guarda lo que entró aunque la fuente cambie después', () => {
    const r = resumirAhorro(
      datos({
        congelados: [
          { incomeId: 'sueldo', mes: '2026-08', monto: 4000, negocio: 0 },
          { incomeId: 'sueldo', mes: '2026-09', monto: 4000, negocio: 0 },
        ],
      }),
      [sueldo({ amount: 4500 })],
      COMPLETO,
    );
    expect(r.meses.map((m) => m.entro)).toEqual([4000, 4000, 4500]);
  });

  it('una fuente apagada conserva sus meses congelados', () => {
    const r = resumirAhorro(
      datos({ congelados: [{ incomeId: 'sueldo', mes: '2026-08', monto: 4000, negocio: 0 }] }),
      [sueldo({ isActive: false })],
      COMPLETO,
    );
    expect(r.desde).toBe('2026-08');
    expect(r.meses.map((m) => m.entro)).toEqual([4000, 0, 0]);
  });

  it('la foto ignora un mes que aún no ha cerrado', () => {
    const r = resumirAhorro(
      datos({ congelados: [{ incomeId: 'sueldo', mes: '2026-10', monto: 1, negocio: 0 }] }),
      [sueldo()],
      COMPLETO,
    );
    expect(r.meses[2].entro).toBe(4000);
  });

  it('el acumulado del año cuenta en su mes, a la media de los meses que cubre', () => {
    const ytd = fuente({ id: 'ytd', amount: 24000, frequency: 'ytd', asOf: '2026-08-30', receivedOn: '2026-08-30' });
    expect(fijoDeLaFuente(ytd, '2026-08')).toBe(3000);
    expect(fijoDeLaFuente(ytd, '2026-09')).toBe(0);
    const r = resumirAhorro(datos(), [ytd], COMPLETO);
    expect(r.meses.map((m) => m.entro)).toEqual([3000, 0, 0]);
  });

  it('lo que se repite cuenta desde el mes en que se dio de alta', () => {
    expect(fijoDeLaFuente(sueldo(), '2026-07')).toBe(0);
    expect(fijoDeLaFuente(sueldo(), '2026-08')).toBe(4000);
    expect(fijoDeLaFuente(cheque('c', 100, '2026-08-01'), '2026-08')).toBe(0);
  });
});

describe('fijosPorCongelar', () => {
  it('propone los meses cerrados con dinero que aún no tienen foto', () => {
    const porCongelar = fijosPorCongelar(
      [sueldo({ businessShare: 10 }), cheque('c1', 900, '2026-09-01')],
      [{ incomeId: 'sueldo', mes: '2026-08', monto: 4000, negocio: 400 }],
      '2026-10-20',
    );
    expect(porCongelar).toEqual([{ incomeId: 'sueldo', mes: '2026-09', monto: 4000, negocio: 400 }]);
  });

  it('del acumulado del año, solo su mes; nada del mes de hoy', () => {
    const ytd = fuente({ id: 'ytd', amount: 24000, frequency: 'ytd', asOf: '2026-08-30' });
    expect(fijosPorCongelar([ytd], [], '2026-10-20')).toEqual([{ incomeId: 'ytd', mes: '2026-08', monto: 3000, negocio: 0 }]);
    expect(fijosPorCongelar([sueldo({ receivedOn: '2026-10-01' })], [], '2026-10-20')).toEqual([]);
  });

  it('una fuente apagada no se congela', () => {
    expect(fijosPorCongelar([sueldo({ isActive: false })], [], '2026-10-20')).toEqual([]);
  });
});

describe('cuánto deberías tener', () => {
  it('el último saldo más lo que entró y salió después de ese día', () => {
    const r = resumirAhorro(
      datos({
        hoy: '2026-10-20',
        saldos: [{ id: 's1', dia: '2026-10-05', monto: 7000 }],
        salidas: [
          salida('2026-10-05', 'super', 90), // el mismo día: ya está en el saldo
          salida('2026-10-12', 'fuera', 45.25),
          salida('2026-10-14', 'super', 70, { conTarjeta: true }),
          salida('2026-10-25', 'recibo', 500), // fecha futura: aún no salió
        ],
      }),
      [sueldo(), cheque('c1', 600, '2026-10-16'), cheque('c2', 900, '2026-10-28')],
      COMPLETO,
    );
    // El sueldo de octubre entró el día 1, antes del saldo.
    expect(r.saldo).toEqual({ id: 's1', dia: '2026-10-05', monto: 7000 });
    expect(r.deberiasTener).toBe(7000 - 45.25 + 600);
  });

  it('un saldo del mes anterior suma el ingreso fijo del día 1', () => {
    const r = resumirAhorro(
      datos({ hoy: '2026-10-03', saldos: [{ id: 's1', dia: '2026-09-30', monto: 1000 }] }),
      [sueldo()],
      COMPLETO,
    );
    expect(r.deberiasTener).toBe(5000);
  });

  it('sin saldo no hay «deberías tener»: solo lo que ha quedado', () => {
    const r = resumirAhorro(datos(), [sueldo()], COMPLETO);
    expect(r.saldo).toBeNull();
    expect(r.deberiasTener).toBeNull();
    expect(r.cuadres).toEqual([]);
  });
});

describe('el cuadre', () => {
  it('compara el saldo nuevo con el anterior más lo que pasó entre los dos', () => {
    const r = resumirAhorro(
      datos({
        hoy: '2026-11-20',
        saldos: [
          { id: 's1', dia: '2026-10-15', monto: 5000 },
          { id: 's2', dia: '2026-11-15', monto: 8700 },
        ],
        salidas: [
          salida('2026-10-20', 'recibo', 900),
          salida('2026-11-03', 'super', 250),
        ],
      }),
      [sueldo()],
      COMPLETO,
    );
    // 5000 + 4000 (1 nov) − 900 − 250 = 7850; tiene 8700.
    expect(r.cuadres).toEqual([
      { desde: '2026-10-15', hasta: '2026-11-15', esperado: 7850, real: 8700, diferencia: 850 },
    ]);
  });

  it('si falta dinero, la diferencia sale negativa', () => {
    const r = resumirAhorro(
      datos({
        saldos: [
          { id: 's1', dia: '2026-10-01', monto: 2000 },
          { id: 's2', dia: '2026-10-10', monto: 1700 },
        ],
        salidas: [salida('2026-10-04', 'fuera', 100)],
      }),
      [sueldo()],
      COMPLETO,
    );
    expect(r.cuadres[0]).toMatchObject({ esperado: 1900, real: 1700, diferencia: -200 });
  });

  it('solo los últimos cuatro saldos se cuadran', () => {
    const saldos = ['2026-08-31', '2026-09-15', '2026-09-30', '2026-10-05', '2026-10-15'].map((dia, k) => ({
      id: `s${k}`,
      dia,
      monto: 1000,
    }));
    const r = resumirAhorro(datos({ saldos }), [], COMPLETO);
    expect(r.cuadres.map((c) => c.desde)).toEqual(['2026-09-15', '2026-09-30', '2026-10-05']);
    expect(r.saldo?.id).toBe('s4');
    expect(r.recientes.map((s) => s.id)).toEqual(['s0', 's1', 's2', 's3', 's4']);
  });

  it('sin ingresos, el saldo solo baja con lo que sale', () => {
    const r = resumirAhorro(
      datos({ saldos: [{ id: 's1', dia: '2026-10-01', monto: 500 }], salidas: [salida('2026-10-08', 'super', 120)] }),
      [],
      COMPLETO,
    );
    expect(r.deberiasTener).toBe(380);
  });
});
