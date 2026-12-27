/**
 * cuota-del-mes.ts — lo que una tarjeta se lleva ESTE mes, contando lo que ya
 * se le abonó.
 *
 * El Plan restaba solo la cuota que toca, calculada con el saldo de hoy. Los
 * abonos ya hechos no aparecían en ningún sitio: abonar $1.000 bajaba el saldo
 * y con él la cuota, así que lo libre del mes SUBÍA justo después de soltar el
 * dinero, y liquidar una tarjeta la borraba del mes entera.
 *
 * La misma regla que el súper: el mes nunca cuenta menos de lo que ya salió.
 *
 * Módulo PURO. Se prueba en cuota-del-mes.test.ts.
 */

export interface CreditoDelMes {
  balance: number;
  installment: number;
  minimumPayment?: number;
  dueDay?: number | null;
  /** Lo abonado en el mes en curso. */
  paidThisMonth?: number;
}

export interface CuotaDelMes {
  /** Lo que ya salió de la cuenta hacia esta tarjeta. */
  abonado: number;
  /** De lo que exige el banco, lo que falta por pagar este mes. */
  faltaMinimo: number;
  /** De la cuota del plan (mínimo incluido), lo que falta por pagar este mes. */
  faltaCuota: number;
  /** De lo abonado, lo que pasó del mínimo: una decisión, no una obligación. */
  abonadoDeMas: number;
}

/** Menos de medio dólar es el redondeo de la cuota, no algo por pagar. */
const POLVO = 0.5;

const positivo = (n: number | null | undefined) =>
  typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;

/** ¿Ya pasó el vencimiento de este mes? Un día 31 vence el 30 en noviembre. */
export function vencioEsteMes(dueDay: number | null | undefined, now: Date): boolean {
  if (dueDay == null || dueDay < 1) return false;
  const diasDelMes = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return now.getDate() > Math.min(Math.trunc(dueDay), diasDelMes);
}

export function cuotaDelMes(c: CreditoDelMes, now: Date): CuotaDelMes {
  const saldo = positivo(c.balance);
  const abonado = positivo(c.paidThisMonth);
  const cuota = positivo(c.installment);
  const minimo = Math.min(cuota, positivo(c.minimumPayment ?? cuota));

  const falta = (importe: number): number => {
    if (abonado === 0) return importe;
    // Con el vencimiento pasado y un abono hecho, la cuota que se calcula hoy
    // ya es la del mes que viene. Es la regla de `isDebtOverdue`.
    if (saldo === 0 || vencioEsteMes(c.dueDay, now)) return 0;
    // La cuota de hoy sale del saldo YA rebajado. La del mes era la misma
    // proporción sobre el saldo de antes del abono, y de esa se descuenta lo
    // abonado. Restarlo de la de hoy lo contaba dos veces: con una sola cuota
    // por delante, abonar $1.000 de $5.000 dejaba $3.000 por pagar y no $4.000.
    const delMes = importe * (1 + abonado / saldo);
    const resto = Math.min(importe, delMes - abonado);
    return resto < POLVO ? 0 : resto;
  };

  const faltaMinimo = falta(minimo);
  return {
    abonado,
    faltaMinimo,
    faltaCuota: Math.max(faltaMinimo, falta(cuota)),
    abonadoDeMas: faltaMinimo > 0 ? 0 : Math.max(0, abonado - minimo),
  };
}
