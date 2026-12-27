import { NextRequest, NextResponse } from 'next/server';
import { getRouteUser, unauthorized } from '@/lib/route-helpers';
import { leerPagina, leerTopes } from '@/lib/dinero';
import { guardarAjustes } from '@/lib/dinero-data';

/** PUT /api/finance/ajustes — los bloques de su página, en orden, y los topes por categoría. */
export async function PUT(request: NextRequest) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();

  let body: { pagina?: unknown; topes?: unknown } | null;
  try {
    body = (await request.json()) as { pagina?: unknown; topes?: unknown } | null;
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }
  const pagina = body?.pagina === undefined ? undefined : leerPagina(body.pagina);
  const topes = body?.topes === undefined ? undefined : leerTopes(body.topes);
  if (!pagina && !topes) return NextResponse.json({ error: 'Nada que guardar' }, { status: 422 });
  await guardarAjustes(user.userId, { pagina, topes });
  return NextResponse.json({ pagina, topes });
}
