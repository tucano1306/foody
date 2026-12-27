'use client';

import { useCallback, useState, type ReactNode } from 'react';
import { AnimatePresence } from 'framer-motion';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronRightIcon } from '@heroicons/react/24/solid';
import { BTN_PRIMARY, BTN_SOFT, CARD, fmtMoney } from '@/components/finance/finance-ui';
import { fechaCorta } from '@/components/finance/ahorro-ui';
import type { DineroPayload } from '@/lib/dinero-data';
import { AVISOS_A_LA_VISTA, OBJETIVOS, dineroAMano, type Cuenta, type ObjetivoId } from '@/lib/dinero';
import {
  Credito, Cuentas, Deudas, Emergencia, Gasto, GastoGrande, Impuestos, Ingresos, LoQueViene, Metas, Presupuesto, Recurrentes,
} from './bloques';
import CuentaSheet from './CuentaSheet';
import ObjetivosSheet from './ObjetivosSheet';
import TopesSheet from './TopesSheet';

type Hoja = { tipo: 'objetivos' } | { tipo: 'topes' } | { tipo: 'cuenta'; cuenta: Cuenta | null };

/**
 * «Mi dinero»: todo lo del dinero en una pantalla, sin banco conectado.
 *
 * El dueño pidió lo que hacen las secciones de finanzas personales que leen el
 * banco. Aquí se arma con lo que ya se apunta en la app; cada bloque responde
 * a un objetivo y lleva a la pantalla donde se cambia. Se elige en qué
 * trabajar y se ven solo esos bloques.
 *
 * No guarda copia de `data`: tras cada cambio se pide la foto nueva con
 * `router.refresh()` y se pinta esa.
 */
export default function MoneyView({ data: d }: { readonly data: DineroPayload }) {
  const router = useRouter();
  const [hoja, setHoja] = useState<Hoja | null>(null);
  // Referencias estables: ModalShell rehace su efecto si `onClose` cambia.
  const cerrar = useCallback(() => setHoja(null), []);
  const refrescar = useCallback(() => router.refresh(), [router]);

  const tienes = d.cuentas.length > 0 ? d.cuentas.reduce((n, c) => n + c.saldo, 0) : d.ultimoSaldo?.monto ?? null;
  const aMano = dineroAMano(d.cuentas);

  const bloques: Record<ObjetivoId, ReactNode> = {
    cuentas: <Cuentas d={d} onAbrir={(cuenta) => setHoja({ tipo: 'cuenta', cuenta })} />,
    gasto: <Gasto d={d} />,
    recurrentes: <Recurrentes d={d} />,
    recibos: <LoQueViene d={d} />,
    presupuesto: <Presupuesto d={d} onEditar={() => setHoja({ tipo: 'topes' })} />,
    gasto_grande: <GastoGrande d={d} />,
    emergencia: <Emergencia d={d} />,
    compra: <Metas d={d} />,
    deudas: <Deudas d={d} />,
    ingresos: <Ingresos d={d} />,
    credito: <Credito d={d} />,
    impuestos: <Impuestos d={d} />,
  };
  const elegidos = d.objetivos?.length ? new Set<ObjetivoId>(d.objetivos) : null;
  const visibles = OBJETIVOS.filter((o) => !elegidos || elegidos.has(o.id));

  return (
    <div className="space-y-4">
      <section aria-label="Resumen" className={`rounded-3xl p-5 shadow-sm ${CARD}`}>
        <p className="text-xs font-bold text-slate-600">Tienes</p>
        {tienes === null ? (
          <button type="button" onClick={() => setHoja({ tipo: 'cuenta', cuenta: null })} className={`mt-2 rounded-full px-5 py-2.5 text-sm font-bold ${BTN_PRIMARY}`}>
            Apuntar mi primera cuenta
          </button>
        ) : (
          <p className="text-4xl font-black tabular-nums text-black">{fmtMoney(tienes)}</p>
        )}
        {d.cuentas.length === 0 && d.ultimoSaldo && (
          <p className="text-xs text-slate-600">Lo que apuntaste el {fechaCorta(d.ultimoSaldo.dia, d.hoy)} en Tu ahorro</p>
        )}
        {d.cuentas.length > 0 && aMano !== tienes && <p className="text-xs text-slate-600">{fmtMoney(aMano)} a mano, sin las inversiones</p>}
        <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-sky-100 pt-4">
          <div>
            <dt className="text-xs font-bold text-slate-600">Debes</dt>
            <dd className="text-xl font-black tabular-nums text-black">{fmtMoney(d.debes)}</dd>
          </div>
          <div>
            <dt className="text-xs font-bold text-slate-600">{d.libre >= 0 ? 'Libre este mes' : 'Falta por cobrar este mes'}</dt>
            <dd className="text-xl font-black tabular-nums text-black">{fmtMoney(Math.abs(d.libre))}</dd>
          </div>
        </dl>
      </section>

      {d.avisos.length > 0 && (
        <section aria-label="Avisos">
          <ul className="space-y-2">
            {d.avisos.slice(0, AVISOS_A_LA_VISTA).map((a) => (
              <li key={a.id}>
                <Link href={a.href} className={`flex items-center gap-3 rounded-2xl px-4 py-3 ${CARD}`}>
                  <span aria-hidden="true" className="text-xl">{a.emoji}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold leading-snug text-black">{a.titulo}</span>
                    <span className="block text-xs text-slate-600">{a.detalle}</span>
                  </span>
                  <ChevronRightIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-400" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-2">
        {visibles.map((o) => <div key={o.id}>{bloques[o.id]}</div>)}
      </div>

      <div className={`rounded-3xl p-2 ${CARD}`}>
        <button type="button" onClick={() => setHoja({ tipo: 'objetivos' })} className={`w-full rounded-2xl py-3.5 text-sm font-bold ${BTN_SOFT}`}>
          🎯 {elegidos ? 'Cambiar en qué trabajo' : 'Elegir en qué quiero trabajar'}
        </button>
      </div>

      <AnimatePresence>
        {hoja?.tipo === 'objetivos' && <ObjetivosSheet key="objetivos" elegidos={d.objetivos} onClose={cerrar} onGuardado={refrescar} />}
        {hoja?.tipo === 'topes' && <TopesSheet key="topes" topes={d.topes} gastos={d.gastos} mes={d.hoy.slice(0, 7)} onClose={cerrar} onGuardado={refrescar} />}
        {hoja?.tipo === 'cuenta' && <CuentaSheet key="cuenta" cuenta={hoja.cuenta} onClose={cerrar} onGuardado={refrescar} />}
      </AnimatePresence>
    </div>
  );
}
