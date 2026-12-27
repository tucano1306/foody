'use client';

import Icono from '@/components/ui/Icono';
import { useState } from 'react';
import ModalShell from '@/components/finance/ModalShell';
import { BTN_PRIMARY, BTN_SOFT } from '@/components/finance/finance-ui';
import { useToast } from '@/components/ui/Toast';
import { TIPOS_DE_CUENTA, type Cuenta, type TipoDeCuenta } from '@/lib/dinero';
import { parseSignedMoney } from '@/lib/money-input';
import { guardar } from './guardar';

interface Props {
  /** null: una cuenta nueva. */
  readonly cuenta: Cuenta | null;
  readonly onClose: () => void;
  readonly onGuardado: () => void;
}

/** Una cuenta: su nombre y lo que hay. Es lo que un banco conectado haría solo. */
export default function CuentaSheet({ cuenta, onClose, onGuardado }: Props) {
  const toast = useToast();
  const [saldo, setSaldo] = useState(cuenta ? cuenta.saldo.toFixed(2) : '');
  const [nombre, setNombre] = useState(cuenta?.nombre ?? '');
  const [tipo, setTipo] = useState<TipoDeCuenta>(cuenta?.tipo ?? 'corriente');
  const [ocupado, setOcupado] = useState(false);
  const [quitando, setQuitando] = useState(false);
  const valor = parseSignedMoney(saldo);

  async function correr(accion: () => Promise<void>) {
    setOcupado(true);
    try {
      await accion();
      onGuardado();
      onClose();
    } catch (err) {
      toast.show((err as Error).message, 'error');
      setOcupado(false);
    }
  }

  const campo = 'w-full rounded-2xl border border-sky-200 bg-[var(--surface-2)] px-4 py-3 font-bold text-black placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-sky-300';

  return (
    <ModalShell
      title={cuenta ? cuenta.nombre : 'Nueva cuenta'}
      emoji="🏦"
      onClose={onClose}
      footer={
        <div className="flex gap-2">
          {cuenta && (
            <button
              type="button"
              disabled={ocupado}
              onClick={() => (quitando ? void correr(() => guardar(`/api/finance/cuentas/${cuenta.id}`, 'DELETE')) : setQuitando(true))}
              className={`rounded-2xl px-5 py-3 text-sm font-bold ${quitando ? 'bg-slate-800 text-white' : BTN_SOFT}`}
            >
              {quitando ? '¿Quitar?' : 'Quitar'}
            </button>
          )}
          <button
            type="submit"
            form="cuenta-dinero"
            disabled={ocupado || valor === null || nombre.trim() === ''}
            className={`flex-1 rounded-2xl py-3 text-sm font-bold disabled:opacity-50 ${BTN_PRIMARY}`}
          >
            {ocupado ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      }
    >
      <form
        id="cuenta-dinero"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valor === null || !nombre.trim()) return;
          void correr(() => guardar('/api/finance/cuentas', 'POST', { ...(cuenta && { id: cuenta.id }), nombre, tipo, saldo: valor }));
        }}
      >
        <input type="text" inputMode="decimal" autoComplete="off" aria-label="Cuánto hay" placeholder="$0.00" value={saldo} onChange={(e) => setSaldo(e.target.value)} className={`${campo} text-2xl tabular-nums`} />
        <input type="text" aria-label="Nombre de la cuenta" placeholder="Mi cuenta de cheques" maxLength={80} value={nombre} onChange={(e) => setNombre(e.target.value)} className={campo} />
        <div className="grid grid-cols-2 gap-2">
          {TIPOS_DE_CUENTA.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tipo === t.id}
              onClick={() => setTipo(t.id)}
              className={`rounded-2xl border-2 px-3 py-3 text-sm font-bold text-black ${tipo === t.id ? 'border-[var(--accent)] bg-[var(--surface-2)]' : 'border-sky-100 bg-[var(--surface-2)]'}`}
            >
              <Icono e={t.emoji} /> {t.nombre}
            </button>
          ))}
        </div>
      </form>
    </ModalShell>
  );
}
