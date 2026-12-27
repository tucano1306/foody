import Anthropic from '@anthropic-ai/sdk';
import { NextRequest, NextResponse } from 'next/server';
import { getRouteUser, unauthorized } from '@/lib/route-helpers';
import { SISTEMA, datosParaClaude, leerConversacion } from '@/lib/dinero-chat';
import { contarPregunta, getDinero } from '@/lib/dinero-data';

export const maxDuration = 60;

/** Cada pregunta la paga la clave del dueño: un tope para que un bucle no la vacíe. */
const PREGUNTAS_AL_DIA = 60;

/** Lo que se le dice al usuario cuando Claude falla. El detalle va al log. */
function excusa(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return 'La clave de Claude no sirve. Revísala en Vercel (ANTHROPIC_API_KEY).';
  if (err instanceof Anthropic.RateLimitError) return 'Claude está ocupado. Prueba en un minuto.';
  if (err instanceof Anthropic.BadRequestError && /credit/i.test(err.message)) return 'La cuenta de Claude se quedó sin saldo. Recárgala en console.anthropic.com.';
  return 'Claude no pudo responder. Prueba otra vez.';
}

/**
 * POST /api/finance/chat — preguntarle a Claude por tu dinero.
 *
 * Responde texto plano que va llegando. Los datos los junta el servidor en
 * cada pregunta: el teléfono solo manda la conversación, que no se guarda.
 */
export async function POST(request: NextRequest) {
  const user = await getRouteUser(request);
  if (!user) return unauthorized();
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return NextResponse.json({ error: 'Falta la clave de Claude en Vercel (ANTHROPIC_API_KEY).' }, { status: 501 });

  let body: { mensajes?: unknown } | null;
  try {
    body = (await request.json()) as { mensajes?: unknown } | null;
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }
  const mensajes = leerConversacion(body?.mensajes);
  if (!mensajes) return NextResponse.json({ error: 'Escribe una pregunta' }, { status: 422 });
  if ((await contarPregunta(user.userId)) > PREGUNTAS_AL_DIA) {
    return NextResponse.json({ error: `Van ${PREGUNTAS_AL_DIA} preguntas hoy, que es el tope. Mañana se reinicia.` }, { status: 429 });
  }

  const datos = datosParaClaude(await getDinero(user.userId));
  const stream = new Anthropic({ apiKey }).beta.messages.stream({
    model: 'claude-opus-5-6',
    max_tokens: 16000,
    output_config: { effort: 'medium' },
    // Si un filtro de seguridad rechaza la pregunta por error, la responde otro modelo.
    betas: ['server-side-fallback-2026-06-01'],
    fallbacks: [{ model: 'claude-opus-4-8' }],
    // Las instrucciones y los datos van delante y no cambian entre preguntas
    // seguidas: Claude los lee de su caché y cuestan una fracción.
    system: [
      { type: 'text', text: SISTEMA },
      { type: 'text', text: datos, cache_control: { type: 'ephemeral' } },
    ],
    messages: mensajes.map((m) => ({ role: m.de === 'yo' ? ('user' as const) : ('assistant' as const), content: m.texto })),
  });

  const enc = new TextEncoder();
  let cerrado = false;
  const cuerpo = new ReadableStream<Uint8Array>({
    async start(control) {
      let algo = false;
      const decir = (t: string) => { algo = true; control.enqueue(enc.encode(t)); };
      const avisar = (t: string) => decir(algo ? `\n\n*${t}*` : t);
      try {
        for await (const e of stream) {
          if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') decir(e.delta.text);
          else if (e.type === 'message_delta' && e.delta.stop_reason === 'refusal') avisar('Con eso no te puedo ayudar.');
          else if (e.type === 'message_delta' && e.delta.stop_reason === 'max_tokens') avisar('La respuesta se cortó. Pregúntame por partes.');
        }
      } catch (err) {
        if (cerrado) return;
        console.error('[finance/chat]', err instanceof Anthropic.APIError ? `${err.status} ${err.message}` : err);
        avisar(excusa(err));
      }
      if (!cerrado) control.close();
    },
    // Cerró o tocó «Parar»: no se sigue pagando por lo que nadie va a leer.
    cancel() { cerrado = true; stream.abort(); },
  });
  return new Response(cuerpo, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
}
