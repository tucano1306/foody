'use client';

import Icono from '@/components/ui/Icono';
import { useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { ChevronRightIcon } from '@heroicons/react/24/solid';
import type { MonthlyPayment } from '@foody/types';
import Hoja from '@/components/stores/Hoja';
import ScopeTabs from '@/components/ui/ScopeTabs';
import { haptic } from '@/lib/haptic';
import { matchesFilter, type ScopeFilter } from '@/lib/expense-scope';
import {
  diasDelMes,
  lineasAlDia,
  porDiaEn,
  resumenAlDia,
  totalAlDia,
  type LineaAlDia,
} from '@/lib/apartar-al-dia';

interface Props {
  /** Todos los pagos, sin filtrar: las pestañas de la hoja enseñan los tres totales. */
  readonly pagos: readonly MonthlyPayment[];
  /** La vista de la pantalla; la hoja la comparte, no lleva una suya. */
  readonly ambito: ScopeFilter;
  readonly onAmbito: (ambito: ScopeFilter) => void;
  /** «diciembre». */
  readonly mes: string;
  readonly ahora: Date;
  readonly formato: (n: number) => string;
  readonly iconoDe: (category: string | null) => string;
}

/**
 * «Al día»: la suma de lo que cuesta cada pago por día (lib/apartar-al-dia.ts).
 *
 * El dueño la pidió junto a la cifra de cada tarjeta: «la suma de todos los
 * totales de todos los pagos», pudiendo ver lo personal y lo del negocio por
 * separado. Fuera, una fila con el total; al tocarla, una hoja con la cuenta
 * de cada pago y el total debajo, como se suma en un papel.
 *
 * La hoja usa las mismas pestañas que la pantalla, y con el mismo estado: si
 * llevara uno propio, al cerrarla la pantalla seguiría en «Todo» con la hoja
 * diciendo «Negocio», y las dos cifras no serían del mismo dinero.
 */
export default function SumaAlDia({ pagos, ambito, onAmbito, mes, ahora, formato, iconoDe }: Props) {
  const [abierta, setAbierta] = useState(false);
  const dias = diasDelMes(ahora);
  const lineas = lineasAlDia(pagos, dias);
  const resumen = resumenAlDia(lineas);
  // Ordenadas por la cifra que se ve en esta vista: un mixto puede ser de los
  // más caros en «Todo» y quedarse en poco con solo su parte personal.
  const visibles = lineas
    .filter((l) => matchesFilter(l.businessShare, ambito))
    .map((linea) => ({ linea, cifra: porDiaEn(linea, ambito) }))
    .sort((a, b) => b.cifra - a.cifra);
  if (visibles.length === 0) return null;

  const total = totalAlDia(resumen, ambito);
  // Si alguno es un importe estimado, el total también lo es.
  const aprox = visibles.some(({ linea }) => linea.variable) ? '≈' : '';
  const divisor = `÷ ${dias} días de ${mes}`;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          haptic();
          setAbierta(true);
        }}
        aria-haspopup="dialog"
        className="card w-full flex items-center gap-3 px-4 py-3 text-left transition active:scale-[0.99]"
      >
        <span
          aria-hidden="true"
          className="grid place-items-center w-10 h-10 shrink-0 rounded-2xl text-lg shadow-[var(--glow)]"
          style={{ backgroundImage: 'var(--aurora)' }}
        >
          <Icono e="🎯" className="h-5 w-5" />
        </span>
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-bold text-[var(--ink)]">Al día</span>
          <span className="block t-meta truncate">{divisor}</span>
        </span>
        <span className="t-num text-xl text-[var(--ink)] shrink-0">
          {aprox}
          {formato(total)}
        </span>
        <ChevronRightIcon aria-hidden="true" className="w-4 h-4 shrink-0 text-[var(--ink-subtle)]" />
      </button>

      <AnimatePresence>
        {abierta && (
          <Hoja
            titulo="Al día"
            emoji="🎯"
            subtitulo={divisor}
            onClose={() => setAbierta(false)}
            pie={
              <p className="flex items-baseline justify-between gap-3">
                <span className="font-bold text-[var(--ink)]">Total al día</span>
                <span className="t-num text-2xl text-[var(--ink)]">
                  {aprox}
                  {formato(total)}
                </span>
              </p>
            }
          >
            <div className="space-y-3">
              {/* Se oculta sola si no hay nada del negocio. */}
              <ScopeTabs value={ambito} onChange={onAmbito} summary={resumen} format={formato} />
              <ul className="divide-y divide-[var(--line)]">
                {visibles.map(({ linea, cifra }) => (
                  <li key={linea.id} className="flex items-center gap-3 py-2.5">
                    <span
                      aria-hidden="true"
                      className="grid place-items-center w-9 h-9 shrink-0 rounded-xl bg-[var(--surface-2)] text-base"
                    >
                      <Icono e={iconoDe(linea.category)} />
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-semibold text-[var(--ink)] truncate">{linea.name}</span>
                      <span className="block t-meta truncate">{cuentaDe(linea, ambito, formato)}</span>
                    </span>
                    <span className="t-num text-sm text-[var(--ink)] shrink-0">
                      {linea.variable ? '≈' : ''}
                      {formato(cifra)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </Hoja>
        )}
      </AnimatePresence>
    </>
  );
}

/**
 * La división de cada fila, para que se pueda comprobar con la calculadora:
 * «$310.00 ÷ 31». Lo de cada varios meses dice que es su parte mensual, y un
 * pago mixto, qué parte suya entra en la vista que se mira.
 */
function cuentaDe(l: LineaAlDia, ambito: ScopeFilter, formato: (n: number) => string): string {
  const base = `${formato(l.alMes)}${l.frecuencia === 'monthly' ? '' : ' al mes'} ÷ ${l.dias}`;
  const mixto = l.businessShare > 0 && l.businessShare < 100;
  if (!mixto || ambito === 'all') return base;
  const parte = ambito === 'business' ? l.businessShare : 100 - l.businessShare;
  return `${base} · ${Math.round(parte)} % ${ambito === 'business' ? 'negocio' : 'personal'}`;
}
