import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { getRouteUser, unauthorized } from '@/lib/route-helpers';
import { DIA_VALIDO, apuntarSaldo, hoyEnMiami } from '@/lib/ahorro-data';

/** Más que esto no es un saldo: es un dedazo con ceros de más. */
const TOPE = 100_000_000;

/** ¿Existe ese día en el calendario? «2026-02-31» pasa el patrón y no existe. */
function esDiaReal(dia: string): boolean {
  const [y, m, d] = dia.split('-').map(Number);
  const f = new Date(Date.UTC(y, m - 1, d));
  return f.getUTCFullYear() === y && f.getUTCMonth() === m - 1 && f.getUTCDate() === d;
}

/**
 * POST /api/finance/ahorro/saldos — «hoy tengo $X ahorrado».
 *
 * `dia` es opcional y por defecto hoy (Miami). Puede ser de antes —«el 1 de
 * noviembre tenía tanto»— para que el primer cuadre no tenga que esperar un
 * mes; del futuro no, porque nadie sabe todavía lo que tendrá.
 */
export async function POST(request: NextRequest) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();

  let body: { monto?: unknown; dia?: unknown };
  try {
    body = (await request.json()) as { monto?: unknown; dia?: unknown };
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }

  const monto = typeof body.monto === 'number' ? body.monto : Number.NaN;
  if (!Number.isFinite(monto) || monto < 0 || monto >= TOPE) {
    return NextResponse.json({ error: 'Escribe cuánto tienes, en dólares' }, { status: 422 });
  }

  const hoy = hoyEnMiami();
  const dia = body.dia === undefined || body.dia === null || body.dia === '' ? hoy : String(body.dia);
  if (!DIA_VALIDO.test(dia) || !esDiaReal(dia)) {
    return NextResponse.json({ error: 'Esa fecha no existe' }, { status: 422 });
  }
  if (dia > hoy) {
    return NextResponse.json({ error: 'Esa fecha todavía no ha llegado' }, { status: 422 });
  }

  const saldo = await apuntarSaldo(user.userId, { id: randomUUID(), dia, monto: Math.round(monto * 100) / 100 });
  return NextResponse.json(saldo, { status: 201 });
}
