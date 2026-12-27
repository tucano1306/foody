import { OBJETIVOS } from '@/lib/dinero';
import type { DineroPayload } from '@/lib/dinero-data';

/** Datos inventados para las pruebas de «Mi dinero». */
export const MUESTRA: DineroPayload = {
  hoy: '2026-06-10',
  pagina: OBJETIVOS.map((o) => o.id),
  topes: { dining: 100 },
  topeDelSuper: 400,
  cuentas: [
    { id: 'c1', nombre: 'Cheques', tipo: 'corriente', saldo: 1500, actualizada: '2026-06-09' },
    { id: 'c2', nombre: 'Guardado', tipo: 'ahorro', saldo: 600, actualizada: '2026-04-01' },
  ],
  ultimoSaldo: null,
  tarjetas: [
    { id: 't1', nombre: 'Banco Azul ···2741', saldo: 4200, limite: 9000, interesMes: 5.1, apr: 24, falta: 60, vence: '2026-06-22', estimado: false, enUnRecibo: false, esTarjeta: true, sinCuadrar: null, promos: [{ saldo: 4000, fin: '2026-07-12', interesMes: 80 }] },
    { id: 't2', nombre: 'Banco Sol ···1188', saldo: 700, limite: null, interesMes: 11, apr: 19, falta: 35, vence: '2026-06-28', estimado: true, enUnRecibo: false, esTarjeta: true, sinCuadrar: '2026-06-03', promos: [] },
  ],
  debes: 4900,
  interesMes: 16.1,
  libreDeDeudas: null,
  ordenDePago: ['t2', 't1'],
  gastos: [
    { mes: '2026-03', categoria: 'grocery', total: 310, negocio: 0 }, { mes: '2026-04', categoria: 'grocery', total: 350, negocio: 0 },
    { mes: '2026-05', categoria: 'grocery', total: 290, negocio: 0 }, { mes: '2026-06', categoria: 'grocery', total: 142.3, negocio: 0 },
    { mes: '2026-05', categoria: 'recibo:rent', total: 800, negocio: 0 }, { mes: '2026-06', categoria: 'recibo:rent', total: 800, negocio: 0 },
    { mes: '2026-06', categoria: 'dining', total: 131, negocio: 0 }, { mes: '2026-06', categoria: 'fuel', total: 90, negocio: 45 },
    { mes: '2026-06', categoria: 'intereses', total: 11, negocio: 0 },
  ],
  movimientos: [
    { id: 'v1', origen: 'compra', tipo: 'gasto', dia: '2026-06-09', lugar: 'Súper Norte', categoria: 'grocery', monto: 142.3, negocio: 0 },
    { id: 'v2', origen: 'compra', tipo: 'gasto', dia: '2026-06-08', lugar: 'Pizzería', categoria: 'dining', monto: 81, negocio: 0 },
    { id: 'v3', origen: 'compra', tipo: 'gasto', dia: '2026-06-04', lugar: 'Cafetería', categoria: 'dining', monto: 50, negocio: 0 },
    { id: 'v4', origen: 'abono', tipo: 'abono', dia: '2026-06-03', lugar: 'Banco Sol', categoria: 'abono', monto: 100, negocio: 0 },
    { id: 'v5', origen: 'ingreso', tipo: 'entro', dia: '2026-06-02', lugar: 'Taller', categoria: 'ingreso', monto: 900, negocio: 0 },
    { id: 'v6', origen: 'recibo', tipo: 'gasto', dia: '2026-06-01', lugar: 'Casa', categoria: 'recibo:rent', monto: 800, negocio: 0 },
    { id: 'v7', origen: 'compra', tipo: 'gasto', dia: '2026-05-20', lugar: 'Súper Norte', categoria: 'grocery', monto: 290, negocio: 0 },
  ],
  recurrentes: [
    { id: 'r1', nombre: 'Casa', categoria: 'rent', mensual: 800, cargo: 800, variable: false, pagado: [] },
    { id: 'r2', nombre: 'Internet', categoria: 'internet', mensual: 58, cargo: 58, variable: false, pagado: [{ dia: '2026-04-15', monto: 50 }, { dia: '2026-05-15', monto: 58 }] },
  ],
  vencimientos: [
    { id: 'r2', tipo: 'recibo', nombre: 'Internet', dia: '2026-06-15', monto: 58, estimado: false, atrasado: false },
    { id: 't1', tipo: 'tarjeta', nombre: 'Banco Azul ···2741', dia: '2026-06-22', monto: 60, estimado: false, atrasado: false },
    { id: 't2', tipo: 'tarjeta', nombre: 'Banco Sol ···1188', dia: '2026-06-28', monto: 35, estimado: true, atrasado: false },
  ],
  avisos: [
    { id: 'a', emoji: '⏳', titulo: 'El 0 % de Banco Azul ···2741 se acaba en 32 días', detalle: 'Si quedan $4,000, cobra unos $80 al mes', href: '/debts' },
    { id: 'b', emoji: '📈', titulo: 'Internet subió $8', detalle: 'De $50 a $58', href: '/payments' },
  ],
  metas: [{ id: 'm1', nombre: 'Viaje', emoji: '✈️', tipo: 'travel', guardado: 300, objetivo: 1200, fecha: '2026-12-10' }],
  meses: [{ mes: '2026-04', entro: 2100, salio: 1700 }, { mes: '2026-05', entro: 1300, salio: 1650 }, { mes: '2026-06', entro: 900, salio: 700 }],
  esencialAlMes: 1350,
  libre: 240,
  ingresosDelAnio: { '2026': [{ nombre: 'Taller', total: 4300, negocio: 0 }], '2025': [] },
};
