import { describe, expect, it } from 'vitest';
import type { IncomeSource } from '../finance-engine';
import {
  categoriaDePago,
  CATEGORIA_DE_INGRESO,
  CATEGORIA_DE_TICKET,
  destinoDeRef,
  gastoDePago,
  gastoDeTicket,
  gastosDePago,
  gastosDeTicket,
  huella,
  ingresosAComputo,
  repartirPorNegocio,
} from './mapeo';

/**
 * Las categorías son las que el usuario ya usaba en Computo a mano: lo que
 * llega solo se suma a lo que ya había, no abre líneas nuevas.
 */
describe('categorías', () => {
  it('cada tipo de ticket cae donde el usuario ya los ponía', () => {
    expect(CATEGORIA_DE_TICKET).toEqual({
      grocery: 'Supermercado',
      dining: 'Restaurante',
      fuel: 'Gasolina',
      pharmacy: 'Farmacia',
      home: 'Hogar y ferretería',
      other: 'Otros gastos',
    });
  });

  it('los recibos de Pagos, por su categoría; lo desconocido a «Otros gastos»', () => {
    expect(categoriaDePago('utilities')).toBe('Servicios Públicos');
    expect(categoriaDePago('insurance')).toBe('Seguros');
    expect(categoriaDePago('phone')).toBe('Internet y teléfono');
    expect(categoriaDePago('internet')).toBe('Internet y teléfono');
    expect(categoriaDePago('raro')).toBe('Otros gastos');
    expect(categoriaDePago(null)).toBe('Otros gastos');
  });
});

describe('gastoDeTicket', () => {
  const publix = {
    tripId: 'trip-1',
    kind: 'grocery',
    tripKind: 'grocery',
    amount: 20.675,
    date: '2026-10-06T16:00:00.000Z',
    storeName: ' Publix ',
  };

  it('un ticket de súper: su tienda, su importe y su día', () => {
    expect(gastoDeTicket(publix)).toEqual({
      ref: 'trip:trip-1:grocery',
      fecha: '2026-10-06',
      monto: 20.68,
      categoria: 'Supermercado',
      descripcion: 'Publix',
      notas: 'Desde Foody · Compras',
      destino: 'personal',
    });
  });

  it('el día es el de Miami: una compra de las 22:43 no cae en el siguiente', () => {
    // 02:43 UTC del 7 = 22:43 del 6 en Miami.
    expect(gastoDeTicket({ ...publix, date: '2026-09-07T02:43:00.000Z' }).fecha).toBe('2026-09-06');
  });

  it('la parte de farmacia de un ticket de súper es otro gasto, en Farmacia', () => {
    const g = gastoDeTicket({ ...publix, kind: 'pharmacy', amount: 21.94 });
    expect(g.ref).toBe('trip:trip-1:pharmacy');
    expect(g.categoria).toBe('Farmacia');
    expect(g.notas).toBe('Desde Foody · parte de un ticket de Súper');
  });

  it('sin tienda, el nombre del tipo', () => {
    expect(gastoDeTicket({ ...publix, kind: 'fuel', tripKind: 'fuel', storeName: null }).descripcion).toBe(
      'Gasolina y transporte',
    );
  });
});

describe('gastoDePago', () => {
  it('un recibo pagado: su nombre, lo que se pagó y el mes que cubre', () => {
    expect(
      gastoDePago({
        recordId: 'rec-1',
        paidAt: '2026-10-05T15:00:00.000Z',
        monto: 81.27,
        nombre: 'Luz',
        category: 'utilities',
        month: 10,
        year: 2026,
      }),
    ).toEqual({
      ref: 'payment:rec-1',
      fecha: '2026-10-05',
      monto: 81.27,
      categoria: 'Servicios Públicos',
      descripcion: 'Luz',
      notas: 'Desde Foody · Pagos · octubre 2026',
      destino: 'personal',
    });
  });
});

/**
 * Lo de negocio no entra en la empresa personal. Los tres pagos del negocio
 * (la cuota del coche, el seguro comercial y el permiso del local) están al
 * 100 % de negocio en Foody. Importes inventados: el repo es público.
 */
describe('reparto entre lo personal y lo de negocio', () => {
  const coche = {
    recordId: 'rec-coche',
    paidAt: '2026-10-14T13:00:00.000Z',
    monto: 845,
    nombre: 'Vexa',
    category: 'other',
    month: 10,
    year: 2026,
  };

  it('sin parte de negocio es el mismo gasto, personal y con su ref de siempre', () => {
    expect(gastosDePago(coche)).toEqual([gastoDePago(coche)]);
    expect(gastosDePago({ ...coche, businessShare: 0 })).toEqual([gastoDePago(coche)]);
  });

  it('al 100 % va entero a negocio, con «:negocio» en la ref', () => {
    expect(gastosDePago({ ...coche, businessShare: 100 })).toEqual([
      { ...gastoDePago(coche), ref: 'payment:rec-coche:negocio', destino: 'negocio' },
    ]);
  });

  it('un gasto mixto son dos que suman exactamente el original', () => {
    const partes = gastosDePago({ ...coche, nombre: 'Celular', monto: 134.38, businessShare: 25 });
    expect(partes.map((p) => [p.ref, p.monto, p.destino])).toEqual([
      ['payment:rec-coche', 100.78, 'personal'],
      ['payment:rec-coche:negocio', 33.6, 'negocio'],
    ]);
    expect(partes[0].monto + partes[1].monto).toBeCloseTo(134.38, 10);
    expect(partes[0].notas).toBe('Desde Foody · Pagos · octubre 2026 · parte personal (75 %)');
    expect(partes[1].notas).toBe('Desde Foody · Pagos · octubre 2026 · parte de negocio (25 %)');
  });

  it('un ticket también se reparte, tramo a tramo', () => {
    const depot = { tripId: 't9', kind: 'home', tripKind: 'home', amount: 64.2, date: '2026-10-10T16:00:00.000Z', storeName: 'Home Depot', businessShare: 100 };
    expect(gastosDeTicket(depot).map((g) => [g.ref, g.destino])).toEqual([['trip:t9:home:negocio', 'negocio']]);
  });

  it('un porcentaje fuera de rango no inventa dinero', () => {
    expect(repartirPorNegocio(gastoDePago(coche), 140).map((g) => [g.monto, g.destino])).toEqual([[845, 'negocio']]);
    expect(repartirPorNegocio(gastoDePago(coche), -5).map((g) => [g.monto, g.destino])).toEqual([[845, 'personal']]);
    expect(repartirPorNegocio(gastoDePago(coche), Number.NaN).map((g) => g.destino)).toEqual(['personal']);
  });

  it('el destino se lee de la ref', () => {
    expect(destinoDeRef('payment:rec-coche:negocio')).toBe('negocio');
    expect(destinoDeRef('trip:t1:grocery')).toBe('personal');
  });
});

describe('huella', () => {
  const g = gastoDeTicket({ tripId: 't', kind: 'grocery', tripKind: 'grocery', amount: 10, date: '2026-10-06T16:00:00.000Z', storeName: 'X' });

  it('el mismo gasto da la misma huella', () => {
    expect(huella(g)).toBe(huella({ ...g }));
  });

  it('cambiar el importe, el día o la descripción cambia la huella', () => {
    expect(huella({ ...g, monto: 10.01 })).not.toBe(huella(g));
    expect(huella({ ...g, fecha: '2026-10-07' })).not.toBe(huella(g));
    expect(huella({ ...g, descripcion: 'Y' })).not.toBe(huella(g));
  });

  it('cambiar de empresa también la cambia', () => {
    expect(huella({ ...g, destino: 'negocio' })).not.toBe(huella(g));
  });
});

/**
 * Los ingresos: solo el dinero que entró UN día (cheques y pagos sueltos), y
 * solo lo que es de casa.
 */
describe('ingresosAComputo', () => {
  const cheque = (extra: Partial<IncomeSource> = {}): IncomeSource => ({
    id: 'i1',
    name: 'Obra',
    amount: 1200.5,
    frequency: 'one_time',
    isActive: true,
    note: null,
    businessShare: 0,
    receivedOn: '2026-10-31',
    ...extra,
  });

  it('un cheque es un ingreso con su día, su importe y su nombre', () => {
    expect(ingresosAComputo(cheque())).toEqual([
      {
        ref: 'income:i1',
        fecha: '2026-10-31',
        monto: 1200.5,
        categoria: CATEGORIA_DE_INGRESO,
        descripcion: 'Obra',
        notas: 'Desde Foody · Ingresos',
        destino: 'personal',
      },
    ]);
    expect(CATEGORIA_DE_INGRESO).toBe('Otros Ingresos');
  });

  it('un sueldo, una quincena, un anual o un acumulado no dicen qué día entró qué dinero: no van', () => {
    for (const frequency of ['monthly', 'biweekly', 'weekly', 'yearly', 'ytd'] as const) {
      expect(ingresosAComputo(cheque({ frequency }))).toEqual([]);
    }
  });

  it('apagado o sin día, tampoco', () => {
    expect(ingresosAComputo(cheque({ isActive: false }))).toEqual([]);
    expect(ingresosAComputo(cheque({ receivedOn: null }))).toEqual([]);
    expect(ingresosAComputo(cheque({ receivedOn: undefined }))).toEqual([]);
  });

  it('la nota del usuario va detrás, recortada para que quepa en Computo', () => {
    expect(ingresosAComputo(cheque({ note: '  anticipo  ' }))[0].notas).toBe('Desde Foody · Ingresos · anticipo');
    const larga = ingresosAComputo(cheque({ note: 'x'.repeat(900) }))[0].notas ?? '';
    expect(larga.length).toBeLessThanOrEqual(500);
    expect(ingresosAComputo(cheque({ note: '   ' }))[0].notas).toBe('Desde Foody · Ingresos');
  });

  it('sin nombre, «Ingreso»; el importe, a centavos', () => {
    const [i] = ingresosAComputo(cheque({ name: '  ', amount: 10.005 }));
    expect(i.descripcion).toBe('Ingreso');
    expect(i.monto).toBe(10.01);
  });

  it('de un cobro con parte de negocio solo va la parte de casa, con la misma ref', () => {
    const partes = ingresosAComputo(cheque({ amount: 1000, businessShare: 40 }));
    expect(partes).toEqual([
      expect.objectContaining({ ref: 'income:i1', monto: 600, destino: 'personal', notas: 'Desde Foody · Ingresos · parte personal (60 %)' }),
    ]);
    expect(ingresosAComputo(cheque({ businessShare: 100 }))).toEqual([]);
  });

  it('un ingreso va siempre a la empresa personal', () => {
    expect(destinoDeRef('income:i1')).toBe('personal');
  });

  it('cambiar el importe o el día de un cheque cambia la huella', () => {
    const [i] = ingresosAComputo(cheque());
    const [otroDia] = ingresosAComputo(cheque({ receivedOn: '2026-11-01' }));
    const [otroMonto] = ingresosAComputo(cheque({ amount: 1200.51 }));
    expect(huella(otroDia)).not.toBe(huella(i));
    expect(huella(otroMonto)).not.toBe(huella(i));
  });
});
