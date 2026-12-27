import { describe, expect, it } from 'vitest';
import { cuotaDelMes, vencioEsteMes } from './cuota-del-mes';

const dia = (d: number) => new Date(2026, 11, d, 12);
const tarjeta = { balance: 5000, installment: 500, minimumPayment: 50, dueDay: 22 };

describe('cuotaDelMes', () => {
  it('sin abonos, falta la cuota entera', () => {
    expect(cuotaDelMes(tarjeta, dia(10))).toEqual({ abonado: 0, faltaMinimo: 50, faltaCuota: 500, abonadoDeMas: 0 });
  });

  it('abonar la cuota antes de que venza deja el mes en cero', () => {
    // Debía $5.000 en 10 cuotas de $500; con $500 abonados quedan $4.500 y la
    // cuota de hoy sale a $450. No falta nada de este mes.
    const m = cuotaDelMes({ ...tarjeta, balance: 4500, installment: 450, paidThisMonth: 500 }, dia(10));
    expect(m.faltaCuota).toBe(0);
    expect(m.faltaMinimo).toBe(0);
    expect(m.abonadoDeMas).toBe(450);
  });

  it('con una sola cuota por delante, falta todo el saldo, no el saldo menos lo abonado', () => {
    const m = cuotaDelMes({ ...tarjeta, balance: 4000, installment: 4000, paidThisMonth: 1000 }, dia(10));
    expect(m.faltaCuota).toBe(4000);
  });

  it('un abono a medias deja por pagar el resto', () => {
    // $5.000 en 10 cuotas de $500, abonados $200: el saldo es $4.800 y la cuota de hoy $480.
    const m = cuotaDelMes({ ...tarjeta, balance: 4800, installment: 480, paidThisMonth: 200 }, dia(10));
    expect(m.faltaCuota).toBeCloseTo(300, 2);
  });

  it('pasado el vencimiento, con abono no falta nada; sin abono, sigue faltando', () => {
    expect(cuotaDelMes({ ...tarjeta, paidThisMonth: 60 }, dia(26)).faltaCuota).toBe(0);
    expect(cuotaDelMes(tarjeta, dia(26)).faltaMinimo).toBe(50);
  });

  it('el día del vencimiento todavía no ha vencido, y un 31 vence el último del mes', () => {
    expect(vencioEsteMes(22, dia(22))).toBe(false);
    expect(vencioEsteMes(22, dia(23))).toBe(true);
    expect(vencioEsteMes(31, new Date(2026, 10, 30, 12))).toBe(false);
  });
});
