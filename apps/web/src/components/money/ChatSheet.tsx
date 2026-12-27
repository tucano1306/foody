'use client';

import Icono from '@/components/ui/Icono';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpIcon, StopIcon } from '@heroicons/react/24/solid';
import ModalShell from '@/components/finance/ModalShell';
import { BTN_PRIMARY, BTN_SOFT, CARD } from '@/components/finance/finance-ui';
import Markdown from '@/components/ui/Markdown';
import { idDePieza, type Grafica, type Pieza } from '@/lib/dinero';
import { MAX_PREGUNTA, partirRespuesta, sugerencias } from '@/lib/dinero-chat';
import type { DineroPayload } from '@/lib/dinero-data';
import GraficaFijada from './GraficaFijada';
import type { Chat } from './useChat';

/** Preguntarle a Claude por tu dinero. */
export default function ChatSheet({ d, chat, pagina, onFijar, onClose }: {
  readonly d: DineroPayload;
  readonly chat: Chat;
  readonly pagina: readonly Pieza[];
  readonly onFijar: (g: Grafica) => void;
  readonly onClose: () => void;
}) {
  const [texto, setTexto] = useState('');
  const final = useRef<HTMLDivElement>(null);
  const fijadas = new Set(pagina.map(idDePieza));
  const { mensajes, respondiendo, error } = chat;
  const esperando = respondiendo && mensajes.at(-1)?.de === 'yo';

  // Al preguntar se baja hasta la pregunta; mientras responde no se mueve,
  // para poder leer desde el principio.
  const preguntas = mensajes.filter((m) => m.de === 'yo').length;
  useEffect(() => { final.current?.scrollIntoView?.({ block: 'end' }); }, [preguntas, error]);

  function enviar(t: string) {
    setTexto('');
    void chat.preguntar(t);
  }

  return (
    <ModalShell
      title="Pregúntale a Claude"
      emoji="💬"
      subtitle="Lee lo apuntado en tus finanzas. No cambia nada, y puede equivocarse."
      onClose={onClose}
      footer={
        <form onSubmit={(e) => { e.preventDefault(); if (!respondiendo) enviar(texto); }} className="flex items-end gap-2">
          <textarea
            rows={1}
            maxLength={MAX_PREGUNTA}
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!respondiendo) enviar(texto); }
            }}
            placeholder="Pregunta sobre tu dinero"
            aria-label="Tu pregunta"
            className="field-sizing-content max-h-32 min-h-12 min-w-0 flex-1 resize-none rounded-3xl border border-sky-200 bg-[var(--surface-2)] px-4 py-3 text-base text-black placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-300"
          />
          {respondiendo ? (
            <button type="button" onClick={chat.parar} aria-label="Parar" className={`grid h-12 w-12 shrink-0 place-items-center rounded-full ${BTN_SOFT}`}><StopIcon className="h-5 w-5" /></button>
          ) : (
            <button type="submit" disabled={!texto.trim()} aria-label="Enviar" className={`grid h-12 w-12 shrink-0 place-items-center rounded-full disabled:opacity-40 ${BTN_PRIMARY}`}><ArrowUpIcon className="h-5 w-5" /></button>
          )}
        </form>
      }
    >
      <div className="min-h-[55dvh] space-y-4">
        {mensajes.length === 0 && (
          <ul className="space-y-2">
            {sugerencias(d).map((s) => (
              <li key={s}>
                <button type="button" onClick={() => enviar(s)} className={`w-full rounded-2xl px-4 py-3.5 text-left text-sm font-bold text-black ${CARD}`}>{s}</button>
              </li>
            ))}
          </ul>
        )}
        <div aria-live="polite" aria-busy={respondiendo} className="space-y-4">
          {mensajes.map((m, i) =>
            m.de === 'yo' ? (
              // La conversación solo crece por el final: el índice identifica.
              <p key={i} className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-3xl rounded-br-lg bg-[#1b3a63] px-4 py-2.5 text-sm font-medium text-white">{m.texto}</p>
            ) : (
              <div key={i} className="space-y-3">
                {partirRespuesta(m.texto).map((p, j) => {
                  if (p.tipo === 'texto') return <Markdown key={j} className="dark:prose-invert">{p.texto}</Markdown>;
                  if (p.tipo === 'dibujando') return respondiendo ? <p key={j} className="text-sm text-slate-600">Dibujando…</p> : null;
                  const ya = fijadas.has(p.grafica.id);
                  return (
                    <div key={j} className={`rounded-3xl p-4 ${CARD}`}>
                      <h3 className="mb-2 text-sm font-black text-black">{p.grafica.titulo}</h3>
                      <GraficaFijada g={p.grafica} movimientos={d.movimientos} hoy={d.hoy} />
                      <button type="button" disabled={ya} onClick={() => onFijar(p.grafica)} className={`mt-4 w-full rounded-2xl py-3 text-sm font-bold disabled:opacity-60 ${BTN_SOFT}`}>
                        {ya ? '✓ En tu página' : '＋ Fijar en mi página'}
                      </button>
                    </div>
                  );
                })}
              </div>
            ),
          )}
          {esperando && <p className="animate-pulse text-sm font-bold text-slate-600">Mirando tus números…</p>}
        </div>
        {error && <p role="alert" className={`rounded-2xl px-4 py-3 text-sm font-bold text-black ${CARD}`}><Icono e="⚠️" className="mr-2 h-4 w-4" />{error}</p>}
        {mensajes.length > 0 && !respondiendo && (
          <button type="button" onClick={chat.empezar} className="py-2 text-xs font-bold text-[var(--accent)]">Empezar de nuevo</button>
        )}
        <div ref={final} />
      </div>
    </ModalShell>
  );
}
