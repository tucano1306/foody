import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { getSession } from '@/lib/session';
import ModernTitle from '@/components/layout/ModernTitle';
import MoneyView from '@/components/money/MoneyView';
import { getDinero } from '@/lib/dinero-data';

export const metadata: Metadata = { title: 'Mi dinero — Foody' };

export default async function MoneyPage() {
  const session = await getSession();
  if (!session.isLoggedIn || !session.userId) redirect('/login');

  const data = await getDinero(session.userId);

  return (
    <div className="space-y-5">
      <ModernTitle title="Mi dinero" subtitle="Lo que tienes, lo que debes y lo que viene" />
      <MoneyView data={data} />
    </div>
  );
}
