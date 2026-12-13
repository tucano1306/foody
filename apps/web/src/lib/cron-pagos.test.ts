import { describe, expect, it } from 'vitest';
import {
  claveDelCobro,
  decisionCron,
  mesesDelProximoCobro,
  quedaPorPagar,
  type MesDelCobro,
} from './cron-pagos';
import { PAYMENT_FREQUENCIES } from './payment-frequency';
import { daysUntilNextDue } from './payment-cycle';

const el = (y: number, m: number, d: number) => new Date(y, m - 1, d, 9, 0, 0);

/**
 * Un seguro de $480 cada 6 meses, cobrado el 14, con los cobros en octubre y
 * abril. Antes de esto, el cron lo habría registrado como pagado —y mandado a
 * Computo— el 14 de cada mes.
 */
const SEGURO = { due_day: 14, frequency: 'semiannual', anchor_month: 10 };

describe('decisionCron — recibos que no son mensuales', () => {
  it('el día de cobro de un mes que toca, se cobra', () => {
    expect(decisionCron(SEGURO, el(2026, 10, 14)).tocaCobrarHoy).toBe(true);
    expect(decisionCron(SEGURO, el(2027, 4, 14)).tocaCobrarHoy).toBe(true);
  });

  it('el mismo día de un mes que no toca, NO se cobra', () => {
    expect(decisionCron(SEGURO, el(2026, 11, 14)).tocaCobrarHoy).toBe(false);
    expect(decisionCron(SEGURO, el(2027, 1, 14)).tocaCobrarHoy).toBe(false);
  });

  it('el aviso solo cuando el próximo cobro es de verdad', () => {
    expect(decisionCron(SEGURO, el(2026, 11, 12))).toMatchObject({ dias: 2, vencimientoReal: false });
    expect(decisionCron(SEGURO, el(2027, 4, 12))).toMatchObject({ dias: 2, vencimientoReal: true });
  });

  it('un aviso de fin de mes mira el mes SIGUIENTE, que es cuando cae el cobro', () => {
    const anual = { due_day: 2, frequency: 'annual', anchor_month: 11 };
    // 30 de octubre: el cobro es el 2 de noviembre, mes en que toca.
    expect(decisionCron(anual, el(2026, 10, 30))).toMatchObject({ dias: 3, vencimientoReal: true });
    // 30 de noviembre: el próximo 2 es de diciembre, que no toca.
    expect(decisionCron(anual, el(2026, 11, 30))).toMatchObject({ dias: 2, vencimientoReal: false });
  });

  it('diciembre pasa a enero sin perderse', () => {
    const anual = { due_day: 3, frequency: 'annual', anchor_month: 1 };
    expect(decisionCron(anual, el(2026, 12, 31))).toMatchObject({ dias: 3, vencimientoReal: true });
  });
});

describe('decisionCron — los mensuales siguen igual', () => {
  const RENTA = { due_day: 5, frequency: 'monthly', anchor_month: null };

  it('se cobran todos los meses en su día', () => {
    for (let m = 1; m <= 12; m++) {
      expect(decisionCron(RENTA, el(2026, m, 5)).tocaCobrarHoy).toBe(true);
    }
  });

  it('sin frecuencia guardada (filas viejas) cuenta como mensual', () => {
    expect(decisionCron({ due_day: 5 }, el(2026, 7, 5)).tocaCobrarHoy).toBe(true);
    expect(decisionCron({ due_day: 5 }, el(2026, 7, 3))).toMatchObject({ dias: 2, vencimientoReal: true });
  });
});

/**
 * Un pago automático del día 31 salía en noviembre como «1 mes sin pagar»: el
 * cron esperaba un 31 de noviembre que no llega, mientras la tarjeta ya daba
 * el mes por vencido el 30.
 */
describe('decisionCron — el día de cobro, llevado al largo del mes', () => {
  const DEL_31 = { due_day: 31 };

  it('un recibo del 31 se cobra el 30 en noviembre, y una sola vez', () => {
    expect(decisionCron(DEL_31, el(2026, 11, 30))).toEqual({
      tocaCobrarHoy: true, dias: 0, vencimientoReal: true, cobro: { month: 11, year: 2026 },
    });
    expect(decisionCron(DEL_31, el(2026, 11, 29))).toMatchObject({ tocaCobrarHoy: false, dias: 1 });
    // El 1 de diciembre ya cuenta hacia el 31 de diciembre: no se cobra otra vez.
    expect(decisionCron(DEL_31, el(2026, 12, 1))).toMatchObject({ tocaCobrarHoy: false, dias: 30 });
  });

  it('en febrero se cobra el 28, y el 29 en un año bisiesto', () => {
    expect(decisionCron(DEL_31, el(2027, 2, 28)).tocaCobrarHoy).toBe(true);
    expect(decisionCron(DEL_31, el(2027, 2, 27))).toMatchObject({ tocaCobrarHoy: false, dias: 1 });
    expect(decisionCron(DEL_31, el(2028, 2, 28))).toMatchObject({ tocaCobrarHoy: false, dias: 1 });
    expect(decisionCron(DEL_31, el(2028, 2, 29)).tocaCobrarHoy).toBe(true);
  });

  it('a los días 29 y 30 les pasa lo mismo en febrero', () => {
    for (const due_day of [29, 30]) {
      expect(decisionCron({ due_day }, el(2027, 2, 28)).tocaCobrarHoy).toBe(true);
      expect(decisionCron({ due_day }, el(2028, 2, 28)).tocaCobrarHoy).toBe(false);
      expect(decisionCron({ due_day }, el(2028, 2, 29)).tocaCobrarHoy).toBe(true);
    }
  });

  it('un día que el mes sí tiene no cambia', () => {
    expect(decisionCron(DEL_31, el(2026, 10, 31)).tocaCobrarHoy).toBe(true);
    expect(decisionCron(DEL_31, el(2026, 10, 30))).toMatchObject({ tocaCobrarHoy: false, dias: 1 });
    expect(decisionCron({ due_day: 30 }, el(2026, 11, 30)).tocaCobrarHoy).toBe(true);
    expect(decisionCron({ due_day: 30 }, el(2026, 11, 29)).tocaCobrarHoy).toBe(false);
    expect(decisionCron({ due_day: 28 }, el(2027, 2, 28)).tocaCobrarHoy).toBe(true);
    expect(decisionCron({ due_day: 28 }, el(2027, 2, 27)).tocaCobrarHoy).toBe(false);
  });

  it('el aviso cuenta hasta el último día del mes corto', () => {
    // Antes decía 6 y 3 días: contaba hasta un «31» que no llega.
    expect(decisionCron(DEL_31, el(2027, 2, 25)).dias).toBe(3);
    expect(decisionCron(DEL_31, el(2026, 11, 28)).dias).toBe(2);
  });

  it('al pasar a un mes más corto, el próximo cobro lleva el largo de ESE mes', () => {
    // Del 31 de enero al 28 de febrero hay 28 días, no 30.
    expect(decisionCron({ due_day: 30 }, el(2027, 1, 31))).toEqual({
      tocaCobrarHoy: false, dias: 28, vencimientoReal: true, cobro: { month: 2, year: 2027 },
    });
    expect(decisionCron({ due_day: 30 }, el(2028, 1, 31)).dias).toBe(29);
    expect(decisionCron({ due_day: 29 }, el(2027, 1, 30)).dias).toBe(29);
  });

  it('un semestral del 31 se cobra el 30 de su mes de 30 días, y solo en sus meses', () => {
    const SEMESTRAL = { due_day: 31, frequency: 'semiannual', anchor_month: 6 }; // junio y diciembre
    expect(decisionCron(SEMESTRAL, el(2027, 6, 30)).tocaCobrarHoy).toBe(true);
    expect(decisionCron(SEMESTRAL, el(2027, 12, 31)).tocaCobrarHoy).toBe(true);
    expect(decisionCron(SEMESTRAL, el(2027, 9, 30)).tocaCobrarHoy).toBe(false);
    expect(decisionCron(SEMESTRAL, el(2026, 11, 30))).toMatchObject({ tocaCobrarHoy: false, vencimientoReal: false });
    expect(decisionCron(SEMESTRAL, el(2027, 6, 27))).toMatchObject({ dias: 3, vencimientoReal: true });
  });
});

/**
 * Todos los días de cobro posibles, cada día de 2027 (febrero de 28) y 2028
 * (bisiesto). Se comparan con la pantalla y con una cuenta hecha a mano, día
 * a día, en vez de con la misma fórmula que se quiere probar.
 */
describe('decisionCron — barrido de dos años', () => {
  const DIAS: Date[] = [];
  for (let d = el(2027, 1, 1); d.getFullYear() < 2029; d = el(d.getFullYear(), d.getMonth() + 1, d.getDate() + 1)) {
    DIAS.push(d);
  }

  it('cobra justo el día en que la tarjeta dice «Vence hoy», y una vez cada mes', () => {
    const fallos: string[] = [];
    for (let due_day = 1; due_day <= 31; due_day++) {
      const cobrosPorMes = new Map<string, number>();
      for (const dia of DIAS) {
        const { tocaCobrarHoy } = decisionCron({ due_day }, dia);
        if (tocaCobrarHoy !== (daysUntilNextDue(due_day, false, dia) === 0)) {
          fallos.push(`día ${due_day}, ${dia.toDateString()}: el cron dice ${tocaCobrarHoy}`);
        }
        if (tocaCobrarHoy) {
          const clave = `${dia.getFullYear()}-${dia.getMonth() + 1}`;
          cobrosPorMes.set(clave, (cobrosPorMes.get(clave) ?? 0) + 1);
        }
      }
      if (cobrosPorMes.size !== 24 || [...cobrosPorMes.values()].some((n) => n !== 1)) {
        fallos.push(`día ${due_day}: cobros por mes ${JSON.stringify(Object.fromEntries(cobrosPorMes))}`);
      }
    }
    expect(fallos.slice(0, 10)).toEqual([]);
  });

  it('los días de aviso son los que faltan de verdad hasta el próximo cobro', () => {
    const fallos: string[] = [];
    for (let due_day = 1; due_day <= 31; due_day++) {
      for (const dia of DIAS) {
        // Se avanza de uno en uno hasta el primer día que es día de cobro.
        let faltan = 0;
        for (;;) {
          const f = new Date(dia.getFullYear(), dia.getMonth(), dia.getDate() + faltan);
          const largo = new Date(f.getFullYear(), f.getMonth() + 1, 0).getDate();
          if (f.getDate() === Math.min(due_day, largo)) break;
          faltan++;
        }
        const { dias, cobro } = decisionCron({ due_day }, dia);
        if (dias !== faltan) fallos.push(`día ${due_day}, ${dia.toDateString()}: ${dias} en vez de ${faltan}`);
        // Y el mes del cobro es el de ese día encontrado a mano.
        const llega = new Date(dia.getFullYear(), dia.getMonth(), dia.getDate() + faltan);
        if (cobro.month !== llega.getMonth() + 1 || cobro.year !== llega.getFullYear()) {
          fallos.push(`día ${due_day}, ${dia.toDateString()}: cobro ${cobro.month}/${cobro.year}`);
        }
      }
    }
    expect(fallos.slice(0, 10)).toEqual([]);
  });
});

/**
 * El cron solo lee los pagos de este mes y del siguiente para saber si el
 * próximo cobro ya está pagado. Eso vale mientras el próximo cobro nunca caiga
 * más lejos, con cualquier día y cualquier frecuencia.
 */
describe('el mes del próximo cobro', () => {
  it('es siempre este mes o el siguiente', () => {
    const fallos: string[] = [];
    for (let d = el(2026, 12, 1); d.getFullYear() < 2029; d = el(d.getFullYear(), d.getMonth() + 1, d.getDate() + 1)) {
      const meses = mesesDelProximoCobro(d).map((m) => `${m.month}/${m.year}`);
      for (let due_day = 1; due_day <= 31; due_day++) {
        for (const frequency of PAYMENT_FREQUENCIES) {
          const { cobro } = decisionCron({ due_day, frequency, anchor_month: 3 }, d);
          if (!meses.includes(`${cobro.month}/${cobro.year}`)) {
            fallos.push(`${frequency} del ${due_day}, ${d.toDateString()}: ${cobro.month}/${cobro.year}`);
          }
        }
      }
    }
    expect(fallos.slice(0, 10)).toEqual([]);
  });

  it('en diciembre, el siguiente es enero del año que viene', () => {
    expect(mesesDelProximoCobro(el(2026, 12, 31))).toEqual([{ month: 12, year: 2026 }, { month: 1, year: 2027 }]);
    expect(mesesDelProximoCobro(el(2027, 1, 31))).toEqual([{ month: 1, year: 2027 }, { month: 2, year: 2027 }]);
    expect(decisionCron({ due_day: 3 }, el(2026, 12, 31)).cobro).toEqual({ month: 1, year: 2027 });
  });

  it('la clave distingue el año: enero de 2026 no paga enero de 2027', () => {
    expect(claveDelCobro('p1', { month: 1, year: 2026 })).not.toBe(claveDelCobro('p1', { month: 1, year: 2027 }));
  });
});

/**
 * Lo que decide el aviso de un «posponer» vencido: la misma cuenta que la
 * tarjeta. Un alquiler del 15 dado de alta en agosto de 2026, y un seguro
 * semestral del 14 con cobros en octubre y abril.
 */
describe('quedaPorPagar', () => {
  const ALQUILER = { due_day: 15, frequency: 'monthly', anchor_month: null, created_at: '2026-08-20T12:00:00.000Z' };
  const SEGURO_SEMESTRAL = { ...SEGURO, created_at: '2026-08-20T12:00:00.000Z' };
  const meses = (...lista: [number, number][]): MesDelCobro[] => lista.map(([month, year]) => ({ month, year }));
  const AGO_OCT = meses([8, 2026], [9, 2026], [10, 2026]);

  it('pagado el mes y sin atrasos, no queda nada', () => {
    expect(quedaPorPagar(ALQUILER, [...AGO_OCT, { month: 11, year: 2026 }], el(2026, 11, 20))).toBe(false);
  });

  it('el mes vencido sin pagar queda pendiente', () => {
    expect(quedaPorPagar(ALQUILER, AGO_OCT, el(2026, 11, 20))).toBe(true);
  });

  it('un atraso viejo también, aunque este mes esté pagado', () => {
    expect(quedaPorPagar(ALQUILER, meses([8, 2026], [9, 2026], [11, 2026]), el(2026, 11, 20))).toBe(true);
  });

  it('el cobro de este mes, aún sin vencer, cuenta como pendiente: la tarjeta lo enseña sin pagar', () => {
    expect(quedaPorPagar(ALQUILER, AGO_OCT, el(2026, 11, 10))).toBe(true);
  });

  it('un semestral, en un mes que no le toca y con su cobro pagado, no tiene nada pendiente', () => {
    expect(quedaPorPagar(SEGURO_SEMESTRAL, meses([10, 2026]), el(2026, 11, 20))).toBe(false);
  });

  it('el semestral en su mes: pendiente hasta que se paga', () => {
    expect(quedaPorPagar(SEGURO_SEMESTRAL, meses([10, 2026]), el(2027, 4, 10))).toBe(true);
    expect(quedaPorPagar(SEGURO_SEMESTRAL, meses([10, 2026]), el(2027, 4, 20))).toBe(true);
    expect(quedaPorPagar(SEGURO_SEMESTRAL, meses([10, 2026], [4, 2027]), el(2027, 4, 20))).toBe(false);
  });

  it('acepta la fecha de alta como Date, que es como puede llegar de la base', () => {
    const conDate = { ...ALQUILER, created_at: new Date('2026-08-20T12:00:00.000Z') };
    expect(quedaPorPagar(conDate, AGO_OCT, el(2026, 11, 20))).toBe(true);
    expect(quedaPorPagar(conDate, [...AGO_OCT, { month: 11, year: 2026 }], el(2026, 11, 20))).toBe(false);
  });
});

describe('quedaPorPagar — recibos que estuvieron en pausa', () => {
  const ALQUILER = { due_day: 15, frequency: 'monthly', anchor_month: null, created_at: '2026-08-20T12:00:00.000Z' };
  const PARADO_SEP_OCT = [{ desde: '2026-09-01T12:00:00.000Z', hasta: '2026-11-01T12:00:00.000Z' }];

  it('los meses parados no quedan por pagar', () => {
    expect(quedaPorPagar({ ...ALQUILER, pausas: PARADO_SEP_OCT }, [{ month: 8, year: 2026 }, { month: 11, year: 2026 }], el(2026, 11, 20))).toBe(false);
  });

  it('sin sus pausas, esos dos meses se daban por atrasados', () => {
    expect(quedaPorPagar(ALQUILER, [{ month: 8, year: 2026 }, { month: 11, year: 2026 }], el(2026, 11, 20))).toBe(true);
  });
});
