import { NextRequest, NextResponse } from 'next/server';
import { getRouteUser, notFound, unauthorized } from '@/lib/route-helpers';
import { borrarSaldo } from '@/lib/ahorro-data';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** DELETE /api/finance/ahorro/saldos/:id — quitar un saldo mal apuntado. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();
  const { id } = await params;
  // Un id que no es UUID haría fallar la consulta con un 500; es un 404.
  if (!UUID.test(id)) return notFound('Saldo no encontrado');
  const borrado = await borrarSaldo(user.userId, id);
  if (!borrado) return notFound('Saldo no encontrado');
  return NextResponse.json({ ok: true });
}
