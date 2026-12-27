'use client';

import Icono from '@/components/ui/Icono';
import type { ReactNode } from 'react';
import type { CardStatementInfo, DebtWithProjection } from '@/lib/debt-data';
import { enPromocion, montoSinIntereses } from '@/lib/card-payment';
import type { CondicionesDeCredito, ReglaDelAbono } from '@/lib/condiciones-credito';
import { monthlyInterestOf, monthlyRateAfterPromo, toDateKey } from '@/lib/debt-engine';
import { fmtDateFull, fmtMoney } from './debt-ui';

interface Props {
  readonly tramos: readonly DebtWithProjection[];
  readonly estado: CardStatementInfo | null;
  readonly condiciones: CondicionesDeCredito | null;
}

const A_DONDE_VA: Record<ReglaDelAbono, string> = {
  ley_eeuu: 'El mínimo baja el saldo de tasa más baja. Lo que pagues de más va al de tasa más alta.',
  cara_primero: 'Todo va primero al saldo de tasa más alta.',
  barata_primero: 'Todo va primero al saldo de tasa más baja.',
  proporcional: 'Se reparte entre los saldos según lo que debe cada uno.',
};

/**
 * Las reglas de ESTA tarjeta, con sus cifras de hoy.
 *
 * El dueño: «no está claro cómo se maneja esa tarjeta en la app». Las reglas
 * estaban repartidas entre el abono, las condiciones y el aviso del 0 %; aquí
 * van juntas y cada una con su número, que es lo que las hace entender.
 */
export default function ComoFuncionaLaTarjeta({ tramos, estado, condiciones }: Props) {
  const hoy = toDateKey(new Date());
  const cur = tramos[0]?.currency ?? 'USD';
  const regla = condiciones?.abono ?? 'ley_eeuu';
  const vivos = tramos.filter((t) => t.currentBalance > 0);
  const alCero = vivos.filter((t) => enPromocion(t, hoy) && t.projection.monthlyInterest <= 0);
  const cobran = vivos.filter((t) => t.projection.monthlyInterest > 0);
  const interes = cobran.reduce((s, t) => s + t.projection.monthlyInterest, 0);
  const falta = estado ? Math.max(0, estado.minimumDue - estado.paidSinceClosing) : 0;
  const sinInteres = montoSinIntereses(
    vivos.map((t) => ({ ...t, balance: t.currentBalance })),
    falta,
    hoy,
    regla,
  );

  const reglas: { emoji: string; titulo: string; texto: ReactNode }[] = [
    {
      emoji: '📌',
      titulo: 'El mínimo no es interés',
      texto: 'Es lo menos que aceptan cada mes para no cobrarte atraso. Lo que pagas baja lo que debes.',
    },
    {
      emoji: '📈',
      titulo: interes > 0 ? `El interés ronda ${fmtMoney(interes, cur)} al mes` : 'Hoy no cobra interés',
      texto:
        cobran.length > 0
          ? `Sale solo de ${cobran.map((t) => `${t.name} (${fmtMoney(t.currentBalance, cur)})`).join(' y ')}.`
          : 'Todo lo que debes está en promoción.',
    },
    { emoji: '💸', titulo: 'A dónde va tu pago', texto: A_DONDE_VA[regla] },
    {
      emoji: '🛒',
      titulo: 'Una compra nueva cobra desde el primer día',
      texto: 'Mientras no pagues la tarjeta entera, las compras no tienen días de gracia.',
    },
  ];
  if (sinInteres !== null && interes > 0) {
    reglas.push({
      emoji: '✂️',
      titulo: `Con ${fmtMoney(sinInteres, cur)} dejas de pagar interés`,
      texto: falta > 0 ? 'Cubre el mínimo y liquida lo que cobra.' : 'Liquida el saldo que cobra. El mínimo ya está cubierto.',
    });
  }
  for (const t of alCero) {
    if (!t.promoEndsOn || !t.rateAfterPromo) continue;
    const luego = monthlyInterestOf(t.currentBalance, monthlyRateAfterPromo(t.rateAfterPromo));
    reglas.push({
      emoji: '⏳',
      titulo: `El 0 % acaba el ${fmtDateFull(t.promoEndsOn)}`,
      texto: `Lo que quede pasa al ${t.rateAfterPromo} %. Con lo que debes hoy serían unos ${fmtMoney(luego, cur)} al mes.`,
    });
  }

  return (
    <details className="group rounded-2xl bg-white ring-1 ring-sky-100">
      <summary className="flex cursor-pointer list-none items-center justify-between px-3.5 py-3 text-sm font-bold text-black">
        Cómo funciona esta tarjeta
        <span aria-hidden="true" className="text-slate-400 transition-transform group-open:rotate-180">⌄</span>
      </summary>
      <ul className="space-y-3 border-t border-sky-50 px-3.5 py-3">
        {reglas.map((r) => (
          <li key={r.titulo} className="flex gap-3">
            <span aria-hidden="true"><Icono e={r.emoji} className="h-4 w-4" /></span>
            <span className="min-w-0">
              <span className="block text-sm font-bold text-black">{r.titulo}</span>
              <span className="block text-xs leading-snug text-slate-600">{r.texto}</span>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
