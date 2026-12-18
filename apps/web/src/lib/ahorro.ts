/**
 * ahorro.ts — cuánto te quedó cada mes y cuánto deberías tener ahorrado.
 *
 * El dueño lo pidió con un ejemplo: «gano al mes 10 000, se me van 5 000 en
 * gastos: la app debería decirme cuánto tengo ahorrado y cuánto debería
 * tener». El Plan ya decía cuánto queda libre ESTE mes, pero nada llevaba la
 * cuenta de un mes al siguiente.
 *
 * Se cuenta el dinero que ENTRA y SALE de la cuenta, no el gasto en sí:
 *
 *  - Entra: cada cheque suelto el día que se cobró, y el ingreso fijo (sueldo,
 *    acumulado del año) el día 1 de su mes, que es como lo cuenta el Plan.
 *  - Sale: los tickets de súper y de fuera, los recibos pagados y los abonos a
 *    tarjetas y créditos.
 *  - Lo pagado CON TARJETA no sale ese día: sale cuando se abona la tarjeta, y
 *    ese abono ya está en la cuenta. Restar los dos era contar dos veces.
 *
 * Con eso salen tres cosas:
 *
 *  1. Lo que quedó cada mes: entró menos salió (`meses`).
 *  2. Lo que deberías tener hoy: el último saldo que apuntaste más lo que entró
 *     y salió desde entonces. Sin saldo, lo que te ha quedado desde el primer
 *     mes con ingresos.
 *  3. El cuadre: un saldo nuevo se compara con lo que la app esperaba desde el
 *     anterior. La diferencia es dinero que la app no vio —efectivo, un gasto
 *     sin apuntar— o un ticket pagado con tarjeta que no se marcó.
 *
 * Módulo PURO. Se prueba en ahorro.test.ts.
 */
import type { ExpenseKind } from '@foody/types';
import { countsInMonth, monthlyRate, type IncomeSource } from '@/lib/finance-engine';

export type TipoDeSalida = 'super' | 'fuera' | 'recibo' | 'tarjeta';
export const TIPOS_DE_SALIDA: readonly TipoDeSalida[] = ['super', 'fuera', 'recibo', 'tarjeta'];

/** Lo que salió un día, de un tipo. */
export interface SalidaDelDia {
  /**
   * YYYY-MM-DD en el calendario de Miami. Lo anterior al saldo más viejo que
   * se compara llega sumado en el día 1 de su mes: para las barras basta el
   * mes, y así cada carga del Plan no trae un año de filas día a día.
   */
  dia: string;
  tipo: TipoDeSalida;
  /** Pagado con tarjeta de crédito: no sale de la cuenta ese día. */
  conTarjeta: boolean;
  total: number;
  /** De `total`, la parte del negocio. */
  negocio: number;
}

/**
 * Lo que una fuente FIJA puso en un mes ya cerrado, tal como se vio al
 * cerrarlo.
 *
 * Sin esta foto, el pasado se reescribía: subir el sueldo, apagar una fuente o
 * actualizar el acumulado del año cambiaba lo que entró en meses que ya
 * pasaron. Una fuente BORRADA sí se lleva sus fotos (la carga solo trae las de
 * fuentes que existen): borrar es «esto nunca fue», apagar es «ya no entra».
 */
export interface IngresoFijoCongelado {
  incomeId: string;
  /** YYYY-MM */
  mes: string;
  monto: number;
  negocio: number;
}

/** Lo que el usuario dice que tiene, un día. */
export interface SaldoReal {
  id: string;
  /** YYYY-MM-DD */
  dia: string;
  monto: number;
}

export interface DatosDeAhorro {
  salidas: SalidaDelDia[];
  congelados: IngresoFijoCongelado[];
  /** Del más viejo al más nuevo, uno por día como mucho. */
  saldos: SaldoReal[];
  /** Hoy, YYYY-MM-DD, en el calendario de Miami. */
  hoy: string;
}

export interface MesDeAhorro {
  /** YYYY-MM */
  mes: string;
  entro: number;
  /** De `entro`, lo que fueron cheques sueltos; el resto es el ingreso fijo. */
  sueltos: number;
  salio: Record<TipoDeSalida, number>;
  salioTotal: number;
  /** Pagado con tarjeta este mes: aquí no se resta, lo resta el abono. */
  conTarjeta: number;
  quedo: number;
  /** El mes de hoy: sus cifras todavía se mueven. */
  enCurso: boolean;
}

/** Un saldo comparado con lo que la app esperaba desde el anterior. */
export interface Cuadre {
  /** Día del saldo anterior. */
  desde: string;
  /** Día del saldo nuevo. */
  hasta: string;
  esperado: number;
  real: number;
  /** real − esperado. Negativo: se escapó dinero. Positivo: hay más de lo que la app vio. */
  diferencia: number;
}

/** Un ticket del mes, para marcar desde el ahorro los pagados con tarjeta. */
export interface TicketDelMes {
  id: string;
  /** YYYY-MM-DD */
  dia: string;
  tienda: string;
  tipo: ExpenseKind;
  total: number;
  conTarjeta: boolean;
}

export interface ResumenDeAhorro {
  /** El día con el que se calculó (Miami): las fechas de la pantalla cuentan desde él. */
  hoy: string;
  /** Primer mes con ingresos (YYYY-MM): antes de eso la app no sabe lo que entraba. */
  desde: string | null;
  meses: MesDeAhorro[];
  /** Lo que quedó sumando todos los meses, el de hoy incluido. */
  acumulado: number;
  /** Lo que queda de media en un mes cerrado. */
  promedio: number | null;
  /** De lo que entra, la parte que queda (0–1), en los meses cerrados. */
  tasa: number | null;
  /** El último saldo apuntado. */
  saldo: SaldoReal | null;
  /** Los últimos saldos, del más viejo al más nuevo, para poder corregirlos. */
  recientes: SaldoReal[];
  /** El último saldo más lo que entró y salió desde ese día hasta hoy. */
  deberiasTener: number | null;
  /** Los cuadres de los últimos saldos, el más reciente al final. */
  cuadres: Cuadre[];
}

/**
 * Cuántos cuadres se calculan: los de los últimos cuatro saldos. La carga trae
 * día a día solo lo posterior al más viejo de ellos (ver `SalidaDelDia.dia`),
 * así que un cuadre más antiguo saldría con cifras agrupadas por mes.
 */
export const SALDOS_QUE_SE_CUADRAN = 4;

/** Cuántos saldos viajan a la pantalla para verlos y quitar uno mal puesto. */
export const SALDOS_RECIENTES = 6;

const centavos = (n: number) => Math.round(n * 100) / 100;
const mesDe = (dia: string) => dia.slice(0, 7);
const MES_VALIDO = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Un instante a mediodía UTC del día 15: `countsInMonth` mira el mes con la
 * hora LOCAL, y el 15 a mediodía cae en el mismo mes desde cualquier zona.
 */
function instanteDelMes(mes: string): Date {
  const [y, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 15, 12));
}

function mesAnterior(mes: string): string {
  const [y, m] = mes.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** Los meses de `desde` a `hasta`, los dos incluidos. */
export function mesesEntre(desde: string, hasta: string): string[] {
  if (!MES_VALIDO.test(desde) || !MES_VALIDO.test(hasta)) return [];
  const out: string[] = [];
  let [y, m] = desde.split('-').map(Number);
  const [yh, mh] = hasta.split('-').map(Number);
  // El tope es por si llega una fecha absurda (año 1900): mejor una lista
  // corta que una página colgada.
  while ((y < yh || (y === yh && m <= mh)) && out.length < 600) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

const esFija = (i: IncomeSource) => i.frequency !== 'one_time';

/**
 * Desde qué mes cuenta una fuente fija.
 *
 * Un acumulado del año, solo en el mes en que se apuntó (la regla del Plan).
 * Lo que se repite, desde el mes en que se dio de alta: antes de eso la app no
 * sabe si ya existía, y suponerlo inflaría meses en los que no veía los gastos.
 */
function mesInicialDeLaFuente(i: IncomeSource): string | null {
  const fecha = i.frequency === 'ytd' ? i.asOf : i.receivedOn;
  const mes = fecha ? mesDe(fecha) : null;
  return mes && MES_VALIDO.test(mes) ? mes : null;
}

/** Lo que una fuente fija pone en un mes, calculado con lo que dice HOY. */
export function fijoDeLaFuente(i: IncomeSource, mes: string): number {
  if (!esFija(i)) return 0;
  const inicio = mesInicialDeLaFuente(i);
  if (!inicio || mes < inicio) return 0;
  const instante = instanteDelMes(mes);
  if (!countsInMonth(i, instante)) return 0;
  const v = monthlyRate(i, instante);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

const parteDelNegocio = (monto: number, share: number | undefined) =>
  monto * Math.min(100, Math.max(0, share ?? 0)) / 100;

/**
 * Lo que hay que congelar: cada fuente fija, en cada mes YA CERRADO en que puso
 * dinero, si aún no tiene su foto. Lo guarda el servidor; aquí solo se decide.
 *
 * Los meses en que una fuente no puso nada no se congelan: si después se
 * apunta un acumulado con fecha de ese mes, tiene que poder contar.
 */
export function fijosPorCongelar(
  incomes: readonly IncomeSource[],
  congelados: readonly IngresoFijoCongelado[],
  hoy: string,
): IngresoFijoCongelado[] {
  const mesActual = mesDe(hoy);
  if (!MES_VALIDO.test(mesActual)) return [];
  const yaEstan = new Set(congelados.map((c) => `${c.incomeId}|${c.mes}`));
  const out: IngresoFijoCongelado[] = [];
  for (const i of incomes) {
    if (!esFija(i)) continue;
    const inicio = mesInicialDeLaFuente(i);
    if (!inicio || inicio >= mesActual) continue;
    for (const mes of mesesEntre(inicio, mesAnterior(mesActual))) {
      if (yaEstan.has(`${i.id}|${mes}`)) continue;
      const monto = fijoDeLaFuente(i, mes);
      if (monto <= 0) continue;
      out.push({
        incomeId: i.id,
        mes,
        monto: centavos(monto),
        negocio: centavos(parteDelNegocio(monto, i.businessShare)),
      });
    }
  }
  return out;
}

/** Un movimiento de dinero con su día: positivo entra, negativo sale. */
interface Evento {
  dia: string;
  monto: number;
}

/** Lo que entró y salió en (desde, hasta]: después de `desde`, hasta `hasta` incluido. */
function flujoEntre(eventos: readonly Evento[], desde: string, hasta: string): number {
  let suma = 0;
  for (const e of eventos) {
    if (e.dia > desde && e.dia <= hasta) suma += e.monto;
  }
  return suma;
}

export function resumirAhorro(
  datos: DatosDeAhorro,
  incomes: readonly IncomeSource[],
  opciones: { readonly soloPersonal: boolean },
): ResumenDeAhorro {
  const { soloPersonal } = opciones;
  const mesActual = mesDe(datos.hoy);
  /** Lo que cuenta de una cifra con su parte del negocio, según el ámbito. */
  const cuenta = (total: number, negocio: number) => (soloPersonal ? total - negocio : total);

  // ── Ingreso fijo por mes ──────────────────────────────────────────────────
  // Un mes cerrado manda su foto; el de hoy, o una fuente que en ese mes no
  // llegó a congelarse, se calcula con lo que dicen las fuentes ahora.
  const fuentesFijas = incomes.filter(esFija);
  const calcularFijo = (mes: string): number => {
    let suma = 0;
    const congeladas = new Set<string>();
    if (mes < mesActual) {
      for (const c of datos.congelados) {
        if (c.mes !== mes) continue;
        congeladas.add(c.incomeId);
        suma += cuenta(c.monto, c.negocio);
      }
    }
    for (const i of fuentesFijas) {
      if (congeladas.has(i.id)) continue;
      const monto = fijoDeLaFuente(i, mes);
      if (monto > 0) suma += cuenta(monto, parteDelNegocio(monto, i.businessShare));
    }
    return suma;
  };
  const fijos = new Map<string, number>();
  const fijoDelMes = (mes: string): number => {
    let v = fijos.get(mes);
    if (v === undefined) {
      v = calcularFijo(mes);
      fijos.set(mes, v);
    }
    return v;
  };

  // ── Cheques sueltos ───────────────────────────────────────────────────────
  const sueltos: Evento[] = incomes
    .filter((i) => !esFija(i) && i.isActive && i.amount > 0 && i.receivedOn)
    .map((i) => ({
      dia: i.receivedOn as string,
      monto: cuenta(i.amount, parteDelNegocio(i.amount, i.businessShare)),
    }));

  // ── Desde cuándo ──────────────────────────────────────────────────────────
  const inicios: string[] = [
    ...datos.congelados.map((c) => c.mes),
    ...sueltos.map((s) => mesDe(s.dia)),
    ...fuentesFijas
      .filter((i) => i.isActive)
      .map((i) => mesInicialDeLaFuente(i))
      .filter((m): m is string => m !== null),
  ].filter((m) => MES_VALIDO.test(m));
  const primero = inicios.length > 0 ? inicios.reduce((a, b) => (a < b ? a : b)) : null;
  // Un cheque con fecha futura no puede adelantar la historia más allá de hoy.
  const desde = primero === null ? null : primero > mesActual ? mesActual : primero;

  // ── Meses ─────────────────────────────────────────────────────────────────
  const vacio = (): Record<TipoDeSalida, number> => ({ super: 0, fuera: 0, recibo: 0, tarjeta: 0 });
  const meses: MesDeAhorro[] = (desde ? mesesEntre(desde, mesActual) : []).map((mes) => ({
    mes,
    entro: 0,
    sueltos: 0,
    salio: vacio(),
    salioTotal: 0,
    conTarjeta: 0,
    quedo: 0,
    enCurso: mes === mesActual,
  }));
  const porMes = new Map(meses.map((m) => [m.mes, m]));

  for (const m of meses) m.entro += fijoDelMes(m.mes);
  for (const s of sueltos) {
    const m = porMes.get(mesDe(s.dia));
    if (!m) continue;
    m.entro += s.monto;
    m.sueltos += s.monto;
  }
  for (const s of datos.salidas) {
    const m = porMes.get(mesDe(s.dia));
    if (!m) continue;
    const monto = cuenta(s.total, s.negocio);
    if (s.conTarjeta) m.conTarjeta += monto;
    else m.salio[s.tipo] += monto;
  }
  for (const m of meses) {
    m.entro = centavos(m.entro);
    m.sueltos = centavos(m.sueltos);
    m.conTarjeta = centavos(m.conTarjeta);
    for (const t of TIPOS_DE_SALIDA) m.salio[t] = centavos(m.salio[t]);
    m.salioTotal = centavos(TIPOS_DE_SALIDA.reduce((sum, t) => sum + m.salio[t], 0));
    m.quedo = centavos(m.entro - m.salioTotal);
  }

  const acumulado = centavos(meses.reduce((sum, m) => sum + m.quedo, 0));
  const cerrados = meses.filter((m) => !m.enCurso);
  const promedio = cerrados.length > 0
    ? centavos(cerrados.reduce((sum, m) => sum + m.quedo, 0) / cerrados.length)
    : null;
  const entroCerrado = cerrados.reduce((sum, m) => sum + m.entro, 0);
  const tasa = entroCerrado > 0
    ? cerrados.reduce((sum, m) => sum + m.quedo, 0) / entroCerrado
    : null;

  // ── Saldos ────────────────────────────────────────────────────────────────
  // El ingreso fijo entra el día 1, como en las barras. Los gastos de antes del
  // primer mes con ingresos también cuentan aquí: si el saldo es de antes, ese
  // dinero salió de verdad de lo que había.
  const eventos: Evento[] = [
    ...meses.map((m) => ({ dia: `${m.mes}-01`, monto: fijoDelMes(m.mes) })),
    ...sueltos,
    ...datos.salidas
      .filter((s) => !s.conTarjeta)
      .map((s) => ({ dia: s.dia, monto: -cuenta(s.total, s.negocio) })),
  ];

  const saldos = datos.saldos;
  const saldo = saldos.length > 0 ? saldos[saldos.length - 1] : null;
  const deberiasTener = saldo ? centavos(saldo.monto + flujoEntre(eventos, saldo.dia, datos.hoy)) : null;

  const cuadres: Cuadre[] = [];
  const recientes = saldos.slice(-SALDOS_QUE_SE_CUADRAN);
  for (let k = 1; k < recientes.length; k += 1) {
    const antes = recientes[k - 1];
    const ahora = recientes[k];
    const esperado = centavos(antes.monto + flujoEntre(eventos, antes.dia, ahora.dia));
    cuadres.push({
      desde: antes.dia,
      hasta: ahora.dia,
      esperado,
      real: ahora.monto,
      diferencia: centavos(ahora.monto - esperado),
    });
  }

  return {
    hoy: datos.hoy,
    desde,
    meses,
    acumulado,
    promedio,
    tasa,
    saldo,
    recientes: saldos.slice(-SALDOS_RECIENTES),
    deberiasTener,
    cuadres,
  };
}
