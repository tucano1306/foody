// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomeSource } from '@/lib/finance-engine';

/**
 * La capa de datos del ahorro con una base de mentira: se comprueba qué lee,
 * qué congela y que un fallo al congelar no tumba el Plan.
 */

interface Consulta { texto: string; valores: unknown[] }
const consultas: Consulta[] = [];
let filasSalidas: Record<string, unknown>[] = [];
let filasCongeladas: Record<string, unknown>[] = [];
let filasSaldos: Record<string, unknown>[] = [];
let filasTickets: Record<string, unknown>[] = [];
let fallaInsertar = false;

vi.mock('@/lib/db', () => ({
  sql: async (partes: TemplateStringsArray, ...valores: unknown[]) => {
    const texto = partes.join('?');
    consultas.push({ texto, valores });
    if (texto.includes('INSERT INTO ahorro_ingresos_fijos')) {
      if (fallaInsertar) throw new Error('sin conexión');
      return [];
    }
    if (texto.includes('WITH corte')) return filasSalidas;
    if (texto.includes('FROM shopping_trips t')) return filasTickets;
    if (texto.includes('FROM ahorro_ingresos_fijos f')) return filasCongeladas;
    if (texto.includes('FROM ahorro_saldos') && texto.includes('ORDER BY dia ASC')) return filasSaldos;
    return [];
  },
}));
vi.mock('@/lib/debt-data', () => ({ ensureDebtSchema: async () => undefined }));

const { leerAhorro, completarAhorro, ticketsDelMes } = await import('./ahorro-data');

// Cifras inventadas.
const SUELDO: IncomeSource = {
  id: '11111111-1111-4111-8111-111111111111', name: 'Trabajo', amount: 4000, frequency: 'monthly',
  isActive: true, note: null, businessShare: 0, receivedOn: '2026-08-03', asOf: null,
};

beforeEach(() => {
  consultas.length = 0;
  fallaInsertar = false;
  // 20 oct 2026, 11:00 en Miami.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-20T15:00:00Z'));
  filasSalidas = [
    { dia: '2026-08-01', tipo: 'recibo', con_tarjeta: false, total: '1500.00', negocio: '0' },
    { dia: '2026-09-01', tipo: 'super', con_tarjeta: true, total: '80.00', negocio: '0' },
    { dia: '2026-10-12', tipo: 'fuera', con_tarjeta: false, total: '45.50', negocio: '10.00' },
    { dia: '2026-10-12', tipo: 'otra-cosa', con_tarjeta: false, total: '999', negocio: '0' },
  ];
  filasCongeladas = [{ income_id: SUELDO.id, mes: '2026-08', monto: '3800.00', negocio: '0' }];
  filasSaldos = [{ id: 's1', dia: '2026-10-05', monto: '6000.00' }];
});
afterEach(() => vi.useRealTimers());

describe('leerAhorro', () => {
  // Primera del archivo: el esquema se crea una vez por proceso (bandera del
  // módulo), así que en las siguientes ya no hay DDL que mirar.
  it('crea sus tablas: un saldo por día y la foto por fuente y mes', async () => {
    await leerAhorro('dueno');
    const ddl = consultas.map((c) => c.texto).join('\n');
    expect(ddl).toContain('CREATE TABLE IF NOT EXISTS ahorro_saldos');
    expect(ddl).toContain('UNIQUE (user_id, dia)');
    expect(ddl).toContain('PRIMARY KEY (user_id, income_id, mes)');
    expect(ddl).toContain('ADD COLUMN IF NOT EXISTS paid_with_credit');
  });

  it('traduce las filas y pone el día de hoy en Miami', async () => {
    const datos = await leerAhorro('dueno');
    expect(datos.hoy).toBe('2026-10-20');
    // Un tipo que no se conoce se descarta en vez de romper la cuenta.
    expect(datos.salidas).toEqual([
      { dia: '2026-08-01', tipo: 'recibo', conTarjeta: false, total: 1500, negocio: 0 },
      { dia: '2026-09-01', tipo: 'super', conTarjeta: true, total: 80, negocio: 0 },
      { dia: '2026-10-12', tipo: 'fuera', conTarjeta: false, total: 45.5, negocio: 10 },
    ]);
    expect(datos.congelados).toEqual([{ incomeId: SUELDO.id, mes: '2026-08', monto: 3800, negocio: 0 }]);
    expect(datos.saldos).toEqual([{ id: 's1', dia: '2026-10-05', monto: 6000 }]);
  });
});

describe('completarAhorro', () => {
  it('congela solo los meses cerrados que faltan, y el pasado manda su foto', async () => {
    const datos = await leerAhorro('dueno');
    const ahorro = await completarAhorro('dueno', [SUELDO], datos);
    const inserciones = consultas.filter((c) => c.texto.includes('INSERT INTO ahorro_ingresos_fijos'));
    // Agosto ya tenía foto; octubre es el mes de hoy.
    expect(inserciones.map((c) => c.valores.slice(1, 4))).toEqual([[SUELDO.id, '2026-09', 4000]]);
    expect(ahorro.completo.meses.map((m) => m.entro)).toEqual([3800, 4000, 4000]);
    // Lo pagado con tarjeta no resta; lo del negocio sale de lo personal.
    expect(ahorro.completo.meses[1].quedo).toBe(4000);
    expect(ahorro.completo.meses[2].salioTotal).toBe(45.5);
    expect(ahorro.personal.meses[2].salioTotal).toBe(35.5);
    expect(ahorro.completo.deberiasTener).toBe(6000 - 45.5);
  });

  it('si la foto no se puede guardar, el ahorro sale igual con las cifras de hoy', async () => {
    fallaInsertar = true;
    const datos = await leerAhorro('dueno');
    const ahorro = await completarAhorro('dueno', [SUELDO], datos);
    expect(ahorro.completo.meses.map((m) => m.entro)).toEqual([3800, 4000, 4000]);
  });
});

describe('ticketsDelMes', () => {
  it('pide un día de más por cada lado y se queda con los del mes en Miami', async () => {
    filasTickets = [
      { id: 't0', store_name: 'Tienda Uno', kind: 'grocery', total_spent: '10.00', paid_with_credit: false, dia: '2026-12-01' },
      { id: 't1', store_name: 'Tienda Uno', kind: 'grocery', total_spent: '20.50', paid_with_credit: true, dia: '2026-11-30' },
      { id: 't2', store_name: '  ', kind: 'raro', total_spent: '7', paid_with_credit: null, dia: '2026-11-01' },
      { id: 't3', store_name: 'Tienda Dos', kind: 'fuel', total_spent: '30', paid_with_credit: false, dia: '2026-10-31' },
    ];
    const tickets = await ticketsDelMes('dueno', '2026-11');
    expect(tickets).toEqual([
      { id: 't1', dia: '2026-11-30', tienda: 'Tienda Uno', tipo: 'grocery', total: 20.5, conTarjeta: true },
      // Sin nombre y con un tipo que no existe: se enseña igual, como súper.
      { id: 't2', dia: '2026-11-01', tienda: 'Sin nombre', tipo: 'grocery', total: 7, conTarjeta: false },
    ]);
    const pedida = consultas.find((c) => c.texto.includes('FROM shopping_trips t'));
    expect(pedida?.valores).toEqual(expect.arrayContaining(['dueno', '2026-11-01', '2026-12-01']));
  });

  it('diciembre pasa al año siguiente', async () => {
    filasTickets = [];
    await ticketsDelMes('dueno', '2026-12');
    const pedida = consultas.find((c) => c.texto.includes('FROM shopping_trips t'));
    expect(pedida?.valores).toEqual(expect.arrayContaining(['2026-12-01', '2027-01-01']));
  });
});
