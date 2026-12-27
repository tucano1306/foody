'use client';

import Icono from '@/components/ui/Icono';
import { useState } from 'react';
import { BTN_PRIMARY, BTN_SOFT, CARD, fmtMoneyFine } from '@/components/finance/finance-ui';
import { useToast } from '@/components/ui/Toast';
import { OBJETIVOS, TIPOS_DE_CUENTA, type Cuenta, type ObjetivoId } from '@/lib/dinero';
import { haptic } from '@/lib/haptic';
import { guardar } from './guardar';

type Paso = 'inicio' | 'objetivos' | 'cuentas';
const GRANDE = 'w-full rounded-2xl py-4 text-base font-bold disabled:opacity-50';

/**
 * La primera vez: qué es, en qué quieres trabajar y qué cuentas tienes.
 *
 * Los mismos pasos que dan las secciones que se conectan al banco, con las
 * cuentas apuntadas a mano en el sitio donde ellas piden la contraseña.
 */
export default function Bienvenida({ cuentas, onAbrirCuenta, onGuardado, onListo }: {
  readonly cuentas: readonly Cuenta[];
  readonly onAbrirCuenta: (c: Cuenta | null) => void;
  readonly onGuardado: () => void;
  readonly onListo: () => void;
}) {
  const toast = useToast();
  const [paso, setPaso] = useState<Paso>('inicio');
  const [marcados, setMarcados] = useState<ReadonlySet<ObjetivoId>>(new Set());
  const [guardando, setGuardando] = useState(false);

  function alternar(id: ObjetivoId) {
    haptic(8);
    setMarcados((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  async function elegir(ids: readonly ObjetivoId[]) {
    setGuardando(true);
    try {
      await guardar('/api/finance/ajustes', 'PUT', { pagina: ids });
      onGuardado();
      setPaso('cuentas');
      globalThis.scrollTo?.({ top: 0 });
    } catch (err) {
      toast.show((err as Error).message, 'error');
    } finally {
      setGuardando(false);
    }
  }

  if (paso === 'inicio') {
    return (
      <section aria-labelledby="bienvenida" className={`rounded-3xl px-6 py-10 text-center shadow-sm ${CARD}`}>
        <Icono e="🏦" className="h-12 w-12" />
        <h2 id="bienvenida" className="mt-5 text-2xl font-black leading-tight text-black">Tu dinero, claro y en un solo sitio</h2>
        <ul className="mx-auto mt-6 max-w-sm space-y-4 text-left text-sm text-slate-700">
          <li className="flex gap-3"><Icono e="💬" /> Pregúntale a Claude en qué se va, qué viene o si algo te alcanza.</li>
          <li className="flex gap-3"><Icono e="📊" /> Mira tus cuentas, gastos, recibos y deudas juntos.</li>
          <li className="flex gap-3"><Icono e="🔒" /> Sin conectar el banco: solo lo que apuntas en Foody.</li>
        </ul>
        <button type="button" onClick={() => setPaso('objetivos')} className={`mt-8 ${GRANDE} ${BTN_PRIMARY}`}>Empezar</button>
      </section>
    );
  }

  if (paso === 'objetivos') {
    return (
      <section aria-labelledby="bienvenida">
        <div className="px-2 pb-5 pt-2 text-center">
          <Icono e="🏦" className="h-10 w-10" />
          <h2 id="bienvenida" className="mt-3 text-2xl font-black leading-tight text-black">¿En qué quieres trabajar?</h2>
          <p className="mt-1 text-sm text-slate-600">Elige las que quieras. Luego se cambia.</p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {OBJETIVOS.map((o) => {
            const activo = marcados.has(o.id);
            return (
              <button
                key={o.id}
                type="button"
                aria-pressed={activo}
                onClick={() => alternar(o.id)}
                className={`flex min-h-32 flex-col items-center justify-center gap-2.5 rounded-3xl border-2 bg-[var(--surface-2)] p-3 text-center transition active:scale-95 ${activo ? 'border-[var(--accent)]' : 'border-sky-100'}`}
              >
                <Icono e={o.emoji} className="h-7 w-7" />
                <span className="text-sm font-bold leading-snug text-black">{o.texto}</span>
              </button>
            );
          })}
        </div>
        <div className="mt-6 space-y-2">
          <button type="button" onClick={() => void elegir([...marcados])} disabled={guardando || marcados.size === 0} className={`${GRANDE} ${BTN_PRIMARY}`}>
            {guardando ? 'Guardando…' : 'Continuar'}
          </button>
          <button type="button" onClick={() => void elegir(OBJETIVOS.map((o) => o.id))} disabled={guardando} className="w-full py-3 text-sm font-bold text-slate-600">
            Omitir y ver todo
          </button>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby="bienvenida" className={`rounded-3xl p-6 shadow-sm ${CARD}`}>
      <p className="text-center"><Icono e="🏦" className="h-10 w-10" /></p>
      <h2 id="bienvenida" className="mt-3 text-center text-2xl font-black leading-tight text-black">¿Qué cuentas tienes?</h2>
      <p className="mt-1 text-center text-sm text-slate-600">Escribe cuánto hay hoy en cada una. Tus tarjetas ya salen de Deudas.</p>
      <ul className="mt-5 divide-y divide-[var(--line)]">
        {cuentas.map((c) => (
          <li key={c.id}>
            <button type="button" onClick={() => onAbrirCuenta(c)} className="flex w-full items-center justify-between gap-3 py-3 text-left">
              <span className="flex items-center gap-3 text-sm font-bold text-black"><Icono e={TIPOS_DE_CUENTA.find((t) => t.id === c.tipo)?.emoji ?? '🏦'} /> {c.nombre}</span>
              <span className="text-sm font-black tabular-nums text-black">{fmtMoneyFine(c.saldo)}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-5 space-y-2">
        <button type="button" onClick={() => onAbrirCuenta(null)} className={`${GRANDE} ${cuentas.length ? BTN_SOFT : BTN_PRIMARY}`}>＋ {cuentas.length ? 'Añadir otra cuenta' : 'Añadir una cuenta'}</button>
        <button type="button" onClick={onListo} className={cuentas.length ? `${GRANDE} ${BTN_PRIMARY}` : 'w-full py-3 text-sm font-bold text-slate-600'}>
          {cuentas.length ? 'Listo' : 'Ahora no'}
        </button>
      </div>
    </section>
  );
}
