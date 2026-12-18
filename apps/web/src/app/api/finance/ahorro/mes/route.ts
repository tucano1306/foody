import { NextRequest, NextResponse } from 'next/server';
import { getRouteUser, unauthorized } from '@/lib/route-helpers';
import { MES_VALIDO, ticketsDelMes } from '@/lib/ahorro-data';

/**
 * GET /api/finance/ahorro/mes?mes=YYYY-MM — los tickets de ese mes, con su
 * marca de tarjeta.
 *
 * Se piden al abrir el mes y no viajan con el Plan: hacen falta solo para
 * marcar los pagados con tarjeta, y traerlos en cada carga sería mover un
 * mes de tickets para nada.
 */
export async function GET(request: NextRequest) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();
  const mes = request.nextUrl.searchParams.get('mes') ?? '';
  if (!MES_VALIDO.test(mes)) {
    return NextResponse.json({ error: 'Mes inválido' }, { status: 422 });
  }
  return NextResponse.json({ tickets: await ticketsDelMes(user.userId, mes) });
}
