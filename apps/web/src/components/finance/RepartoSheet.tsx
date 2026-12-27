'use client';

import Icono from '@/components/ui/Icono';
import { useMemo, useState } from 'react';
import type { PlanInput } from '@/lib/finance-engine';
import { parseMoney } from '@/lib/money-input';
import { repartirCheque, type GrupoDelReparto, type LineaDelReparto } from '@/lib/reparto-cheque';
import ModalShell from './ModalShell';
import { fechaCorta } from './ahorro-ui';
import { BTN_PRIMARY, LABEL, NUM, fmtMoney, todayKey } from './finance-ui';

interface Props {
  /** El cheque recién apuntado; 0 si se abrió desde el botón. */
  readonly montoInicial: number;
  /** El mismo plan que se está mirando: con el negocio o sin él. */
  readonly input: PlanInput;
  readonly onClose: () => void;
}

const GRUPOS: readonly { grupo: GrupoDelReparto; titulo: string }[] = [
  { grupo: 'pagos', titulo: 'Lo que vence pronto' },
  { grupo: 'gastos', titulo: 'Para el día a día' },
  { grupo: 'promo', titulo: 'Tarjetas al 0 %' },
];

function cuando(l: LineaDelReparto, hoy: string): string | null {
  if (l.atrasado) return 'atrasado';
  if (!l.vence) return null;
  return l.grupo === 'promo' ? `el 0 % acaba el ${fechaCorta(l.vence, hoy)}` : `vence el ${fechaCorta(l.vence, hoy)}`;
}

/**
 * «¿A dónde va este cheque?»
 *
 * El monto se puede cambiar: la app no sabe lo que queda en la cuenta de otros
 * cheques, y quien lo sabe es el dueño. No guarda ni paga nada; es la cuenta
 * que haría en un papel.
 */
export default function RepartoSheet({ montoInicial, input, onClose }: Props) {
  const [texto, setTexto] = useState(montoInicial > 0 ? String(montoInicial) : '');
  const monto = parseMoney(texto) ?? 0;
  const hoy = todayKey();
  const reparto = useMemo(() => repartirCheque(monto, input), [monto, input]);

  return (
    <ModalShell
      title="¿A dónde va este dinero?"
      emoji="💸"
      subtitle={`Mirando lo que toca hasta el ${fechaCorta(reparto.hasta, hoy)}`}
      onClose={onClose}
      footer={
        <button type="button" onClick={onClose} className={`w-full rounded-2xl py-3 text-sm font-bold ${BTN_PRIMARY}`}>
          Entendido
        </button>
      }
    >
      <div className="relative">
        <span className="absolute left-4 top-1/2 -translate-y-1/2 text-lg font-black text-slate-400">$</span>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          aria-label="Cuánto tienes para repartir"
          placeholder="0.00"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          className="w-full rounded-2xl border border-sky-200 bg-[var(--surface-2)] py-3 pl-9 pr-4 text-2xl font-black tabular-nums text-black placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-sky-300"
        />
      </div>
      <p className={`mt-1.5 text-[11px] ${LABEL}`}>Si te queda dinero de otro cheque, súmalo aquí.</p>

      {monto > 0 && (
        <div className="mt-4 rounded-2xl bg-linear-to-r from-sky-100 to-blue-100 p-4" role="status">
          {reparto.faltaParaPagos > 0 ? (
            <>
              <p className={`text-[11px] font-bold ${LABEL}`}>
                Te falta para lo que vence pronto
              </p>
              <p className={`text-2xl font-black tabular-nums ${NUM}`}>{fmtMoney(reparto.faltaParaPagos)}</p>
              {reparto.primeraFalta && (
                <p className={`mt-1 text-[11px] ${LABEL}`}>
                  {reparto.primeraFalta.monto < reparto.faltaParaPagos
                    ? `Los primeros ${fmtMoney(reparto.primeraFalta.monto)}, antes del ${fechaCorta(reparto.primeraFalta.vence, hoy)}`
                    : `Antes del ${fechaCorta(reparto.primeraFalta.vence, hoy)}`}
                </p>
              )}
            </>
          ) : (
            <>
              <p className={`text-[11px] font-bold ${LABEL}`}>Te sobra</p>
              <p className={`text-2xl font-black tabular-nums ${NUM}`}>{fmtMoney(reparto.sobra)}</p>
              <p className={`mt-1 text-[11px] ${LABEL}`}>
                {reparto.sobra >= 0.5
                  ? 'Guárdalo para empezar el mes que viene, o mándalo a una meta.'
                  : 'Lo que vence pronto queda cubierto.'}
              </p>
            </>
          )}
        </div>
      )}

      {GRUPOS.map(({ grupo, titulo }) => {
        const lineas = reparto.lineas.filter((l) => l.grupo === grupo);
        if (lineas.length === 0) return null;
        return (
          <section key={grupo} aria-label={titulo} className="mt-5">
            <h3 className={`text-xs font-black ${LABEL}`}>{titulo}</h3>
            <ul className="mt-1">
              {lineas.map((l) => {
                const nota = cuando(l, hoy);
                const completo = l.recibe >= l.pide;
                return (
                  <li key={l.key} className="flex items-center gap-3 border-b border-sky-100 py-2 last:border-b-0">
                    <span aria-hidden="true"><Icono e={l.emoji} className="h-4 w-4" /></span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold text-slate-800">{l.nombre}</p>
                      {nota && <p className="text-[11px] text-slate-500">{nota}</p>}
                    </div>
                    <div className="shrink-0 text-right">
                      <p className={`text-sm font-black tabular-nums ${NUM}`}>
                        {fmtMoney(monto > 0 ? l.recibe : l.pide)}
                      </p>
                      {monto > 0 && !completo && (
                        <p className="text-[11px] tabular-nums text-slate-500">de {fmtMoney(l.pide)}</p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {reparto.lineas.length === 0 && (
        <p className={`mt-5 text-sm ${LABEL}`}>No hay nada por pagar hasta ese día.</p>
      )}
    </ModalShell>
  );
}
