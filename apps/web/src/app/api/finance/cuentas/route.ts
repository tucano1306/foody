import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { getRouteUser, notFound, unauthorized } from '@/lib/route-helpers';
import { leerCuenta } from '@/lib/dinero';
import { guardarCuenta } from '@/lib/dinero-data';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** POST /api/finance/cuentas — apuntar una cuenta, o ponerla al día si trae `id`. */
export async function POST(request: NextRequest) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }
  const cuenta = leerCuenta(body);
  if ('error' in cuenta) return NextResponse.json(cuenta, { status: 422 });

  const conId = body?.id != null;
  if (conId && (typeof body.id !== 'string' || !UUID.test(body.id))) return notFound('Cuenta no encontrada');
  const id = conId ? (body.id as string) : randomUUID();
  if (!(await guardarCuenta(user.userId, { id, ...cuenta }))) return notFound('Cuenta no encontrada');
  return NextResponse.json({ id, ...cuenta }, { status: conId ? 200 : 201 });
}
