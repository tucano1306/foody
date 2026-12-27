import { NextRequest, NextResponse } from 'next/server';
import { getRouteUser, unauthorized } from '@/lib/route-helpers';
import { leerObjetivos, leerTopes } from '@/lib/dinero';
import { guardarAjustes } from '@/lib/dinero-data';

/** PUT /api/finance/ajustes — los objetivos elegidos y los topes por categoría. */
export async function PUT(request: NextRequest) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();

  let body: { objetivos?: unknown; topes?: unknown } | null;
  try {
    body = (await request.json()) as { objetivos?: unknown; topes?: unknown } | null;
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }
  const objetivos = body?.objetivos === undefined ? undefined : leerObjetivos(body.objetivos);
  const topes = body?.topes === undefined ? undefined : leerTopes(body.topes);
  if (!objetivos && !topes) return NextResponse.json({ error: 'Nada que guardar' }, { status: 422 });
  await guardarAjustes(user.userId, { objetivos, topes });
  return NextResponse.json({ objetivos, topes });
}
