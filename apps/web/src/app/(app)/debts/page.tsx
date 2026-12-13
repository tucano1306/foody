import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { sql } from '@/lib/db';
import { ensureExpenseScopeSchema } from '@/lib/ensure-schema';
import { getSession } from '@/lib/session';
import { listDebts } from '@/lib/debt-data';
import type { ObligationPayment } from '@/lib/duplicate-obligations';
import ModernTitle from '@/components/layout/ModernTitle';
import DebtsView from '@/components/debts/DebtsView';
import type { ScopeFilter } from '@/lib/expense-scope';

export const metadata: Metadata = { title: 'Deudas y Créditos — Foody' };

/**
 * Los recibos mensuales, solo con lo que hace falta para detectar la cuota
 * anotada dos veces. Se piden aquí y no desde el cliente: es una lista corta y
 * el servidor ya está hablando con la base.
 */
async function listPaymentsForDuplicateCheck(userId: string): Promise<ObligationPayment[]> {
  // Un recibo en pausa no sale de la cuenta, así que no puede contar dos veces
  // con una deuda (lib/pausa-pagos.ts).
  await ensureExpenseScopeSchema();
  const rows = await sql`
    SELECT id, name, amount FROM monthly_payments
    WHERE user_id = ${userId} AND is_active = true AND paused_at IS NULL
  `;
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    name: String(r.name ?? ''),
    amount: Number.parseFloat(String(r.amount ?? '0')) || 0,
  }));
}

/** El ambito pedido por la URL, o «todo» si no viene o no se entiende. */
function readScope(raw: string | undefined): ScopeFilter {
  return raw === 'personal' || raw === 'business' ? raw : 'all';
}

export default async function DebtsPage({
  searchParams,
}: {
  searchParams: Promise<{ scope?: string }>;
}) {
  const session = await getSession();
  if (!session.isLoggedIn || !session.userId) redirect('/login');

  // El Plan financiero enlaza aqui con el ambito puesto, para que el consejo y
  // la pantalla a la que lleva hablen del mismo dinero.
  const { scope } = await searchParams;

  const [data, payments] = await Promise.all([
    listDebts(session.userId).catch(() => ({
      debts: [],
      portfolio: {
        totalBalance: 0,
        totalMonthlyInterest: 0,
        totalMonthlyCommitment: 0,
        avalanche: [],
        snowball: [],
        costliest: null,
        stuck: [],
        freeDate: null,
      },
    })),
    // Si falla, la sección funciona igual: solo se pierde la detección.
    listPaymentsForDuplicateCheck(session.userId).catch(() => [] as ObligationPayment[]),
  ]);

  return (
    <div className="space-y-5">
      {/* Sin botón «volver a Pagos»: Deudas ya no cuelga de Pagos, es una
          sección propia con su entrada en el menú. */}
      <ModernTitle
        title="Deudas"
        subtitle="Cuánto debes y cuándo quedas libre"
      />

      <DebtsView initial={data} payments={payments} initialScope={readScope(scope)} />
    </div>
  );
}
