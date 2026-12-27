import { NextRequest, NextResponse } from 'next/server';
import { getRouteUser, notFound, unauthorized } from '@/lib/route-helpers';
import { borrarCuenta } from '@/lib/dinero-data';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** DELETE /api/finance/cuentas/:id — dejar de seguir una cuenta. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();
  const { id } = await params;
  if (!UUID.test(id) || !(await borrarCuenta(user.userId, id))) return notFound('Cuenta no encontrada');
  return NextResponse.json({ ok: true });
}
