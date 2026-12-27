'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Mensaje } from '@/lib/dinero-chat';

/**
 * La conversación con Claude. Vive en la página y no en la hoja, para que
 * cerrarla a mirar un bloque no borre lo hablado. No se guarda en ningún sitio.
 */
export function useChat() {
  const [mensajes, setMensajes] = useState<readonly Mensaje[]>([]);
  const [respondiendo, setRespondiendo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const corte = useRef<AbortController | null>(null);

  const parar = useCallback(() => corte.current?.abort(), []);
  useEffect(() => parar, [parar]);

  const preguntar = useCallback(async (texto: string) => {
    const pregunta = texto.trim();
    if (!pregunta || corte.current) return;
    const control = new AbortController();
    corte.current = control;
    const hilo: Mensaje[] = [...mensajes, { de: 'yo', texto: pregunta }];
    setMensajes(hilo);
    setError(null);
    setRespondiendo(true);
    let respuesta = '';
    try {
      const res = await fetch('/api/finance/chat', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mensajes: hilo }),
        signal: control.signal,
      });
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? 'Claude no pudo responder. Prueba otra vez.');
      }
      const lector = res.body.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await lector.read();
        if (done) break;
        respuesta += dec.decode(value, { stream: true });
        setMensajes([...hilo, { de: 'claude', texto: respuesta }]);
      }
      if (!respuesta.trim()) throw new Error('Claude no pudo responder. Prueba otra vez.');
    } catch (err) {
      // Parar es cosa del usuario: lo escrito hasta ahí se queda, sin error.
      if (!control.signal.aborted) {
        const deRed = err instanceof TypeError;
        setError(deRed ? 'Se cortó la conexión. Prueba otra vez.' : (err as Error).message);
      }
    } finally {
      corte.current = null;
      setRespondiendo(false);
    }
  }, [mensajes]);

  const empezar = useCallback(() => { parar(); setMensajes([]); setError(null); }, [parar]);

  return { mensajes, respondiendo, error, preguntar, parar, empezar };
}

export type Chat = ReturnType<typeof useChat>;
