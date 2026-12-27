'use client';

import { useState } from 'react';
import ModalShell from '@/components/finance/ModalShell';
import { BTN_PRIMARY } from '@/components/finance/finance-ui';
import { useToast } from '@/components/ui/Toast';
import { OBJETIVOS, type ObjetivoId } from '@/lib/dinero';
import { haptic } from '@/lib/haptic';
import { guardar } from './guardar';

interface Props {
  readonly elegidos: readonly ObjetivoId[] | null;
  readonly onClose: () => void;
  readonly onGuardado: () => void;
}

/** ¿En qué quieres trabajar? Lo elegido decide qué bloques enseña «Mi dinero». */
export default function ObjetivosSheet({ elegidos, onClose, onGuardado }: Props) {
  const toast = useToast();
  const [marcados, setMarcados] = useState<ReadonlySet<ObjetivoId>>(() => new Set(elegidos ?? []));
  const [guardando, setGuardando] = useState(false);

  function alternar(id: ObjetivoId) {
    haptic(8);
    setMarcados((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  async function continuar() {
    setGuardando(true);
    try {
      await guardar('/api/finance/ajustes', 'PUT', { objetivos: [...marcados] });
      onGuardado();
      onClose();
    } catch (err) {
      toast.show((err as Error).message, 'error');
      setGuardando(false);
    }
  }

  return (
    <ModalShell
      title="¿En qué quieres trabajar?"
      emoji="🐷"
      onClose={onClose}
      footer={
        <button
          type="button"
          onClick={() => void continuar()}
          disabled={guardando || marcados.size === 0}
          className={`w-full rounded-2xl py-3.5 text-sm font-bold disabled:opacity-50 ${BTN_PRIMARY}`}
        >
          {guardando ? 'Guardando…' : 'Continuar'}
        </button>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        {OBJETIVOS.map((o) => {
          const activo = marcados.has(o.id);
          return (
            <button
              key={o.id}
              type="button"
              aria-pressed={activo}
              onClick={() => alternar(o.id)}
              className={`flex min-h-28 flex-col items-center justify-center gap-2 rounded-3xl border-2 p-3 text-center transition active:scale-95 ${
                activo ? 'border-[var(--accent)] bg-white' : 'border-sky-100 bg-white'
              }`}
            >
              <span aria-hidden="true" className="text-2xl leading-none">{o.emoji}</span>
              <span className="text-sm font-bold leading-snug text-black">{o.texto}</span>
            </button>
          );
        })}
      </div>
    </ModalShell>
  );
}
