import type { SupabaseClient } from "@supabase/supabase-js";
import { getWhatsAppProvider } from "@/lib/whatsapp";

/**
 * Transcrição dos áudios do WhatsApp antes da análise da IA.
 *
 * O áudio é baixado da Evolution e enviado ao Groq (whisper-large-v3-turbo,
 * US$ 0,04 por hora de áudio). O texto fica em `wa_messages.transcricao` e
 * entra na conversa que a IA lê, sob a mesma regra de privacidade do prompt:
 * nada que identifique paciente sai na análise.
 *
 * Sem GROQ_API_KEY, ou sem a migração 0037, tudo aqui é um no-op: a análise
 * segue como antes, com "[áudio]".
 */

const MODELO = "whisper-large-v3-turbo";
const URL_GROQ = "https://api.groq.com/openai/v1/audio/transcriptions";

/** Por análise: os áudios mais recentes primeiro, para caber no tempo. */
const MAX_POR_LEAD = 8;
/** Teto de tempo da etapa inteira, para não derrubar a rota que analisa. */
const LIMITE_MS = 25_000;
/** O Groq aceita até 25 MB no plano gratuito; áudio de WhatsApp é bem menor. */
const MAX_BYTES = 24 * 1024 * 1024;

export function transcricaoConfigurada(): boolean {
  return Boolean(process.env.GROQ_API_KEY);
}

function extensao(mime: string | null): string {
  const m = (mime ?? "").toLowerCase();
  if (m.includes("ogg") || m.includes("opus")) return "ogg";
  if (m.includes("mpeg") || m.includes("mp3")) return "mp3";
  if (m.includes("mp4") || m.includes("m4a") || m.includes("aac")) return "m4a";
  if (m.includes("wav")) return "wav";
  if (m.includes("webm")) return "webm";
  return "ogg";
}

/** Manda um áudio ao Groq e devolve o texto (vazio se não houver fala). */
export async function transcreverAudio(
  base64: string,
  mime: string | null,
): Promise<string> {
  const chave = process.env.GROQ_API_KEY;
  if (!chave) throw new Error("GROQ_API_KEY não configurada.");

  const bytes = Buffer.from(base64, "base64");
  if (bytes.byteLength === 0) throw new Error("áudio vazio");
  if (bytes.byteLength > MAX_BYTES) throw new Error("áudio grande demais");

  const tipo = (mime ?? "audio/ogg").split(";")[0].trim() || "audio/ogg";
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)], { type: tipo }), `audio.${extensao(mime)}`);
  form.append("model", MODELO);
  form.append("language", "pt");
  form.append("response_format", "json");
  form.append("temperature", "0");

  const res = await fetch(URL_GROQ, {
    method: "POST",
    headers: { authorization: `Bearer ${chave}` },
    body: form,
    cache: "no-store",
  });
  if (!res.ok) {
    const texto = await res.text().catch(() => "");
    throw new Error(`Groq ${res.status}: ${texto.slice(0, 200)}`);
  }
  const dados = (await res.json()) as { text?: unknown };
  return typeof dados.text === "string" ? dados.text.trim() : "";
}

type AudioPendente = {
  id: string;
  provider_message_id: string;
  media_mime: string | null;
};

/**
 * Transcreve os áudios de um lead que ainda não têm texto. Chamada antes de
 * montar o contexto da análise. Nunca lança: falhar aqui não pode impedir a
 * análise, que segue com o rótulo "[áudio]".
 */
export async function transcreverAudiosDoLead(
  admin: SupabaseClient,
  leadId: string,
): Promise<{ transcritos: number; falhas: number }> {
  const resultado = { transcritos: 0, falhas: 0 };
  if (!transcricaoConfigurada()) return resultado;

  const provider = getWhatsAppProvider();
  if (!provider.baixarMidia) return resultado;

  const { data, error } = await admin
    .from("wa_messages")
    .select("id, provider_message_id, media_mime")
    .eq("lead_id", leadId)
    .eq("provider", "evolution")
    .eq("message_type", "audio")
    .is("transcricao", null)
    .is("transcricao_erro", null)
    .order("sent_at", { ascending: false })
    .limit(MAX_POR_LEAD);
  // Sem a migração 0037 as colunas não existem: segue sem transcrever.
  if (error || !data) return resultado;

  const inicio = Date.now();
  for (const audio of data as AudioPendente[]) {
    if (Date.now() - inicio > LIMITE_MS) break;

    let texto: string | null = null;
    let erro: string | null = null;
    try {
      const midia = await provider.baixarMidia(audio.provider_message_id);
      if (!midia) {
        erro = "arquivo indisponível no WhatsApp";
      } else {
        texto = await transcreverAudio(midia.base64, midia.mimetype ?? audio.media_mime);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // Limite de uso ou falha de rede: tenta de novo na próxima análise.
      if (/Groq (429|5\d\d)|fetch failed|Evolution API 5\d\d/.test(msg)) {
        console.error(`[transcricao] ${audio.id}: ${msg}`);
        resultado.falhas += 1;
        break;
      }
      erro = msg.slice(0, 200);
    }

    const agora = new Date().toISOString();
    const { error: erroGravar } = await admin
      .from("wa_messages")
      .update(
        erro
          ? { transcricao_erro: erro, transcricao_em: agora }
          : { transcricao: texto ?? "", transcricao_em: agora },
      )
      .eq("id", audio.id);
    if (erroGravar) break;

    if (erro) resultado.falhas += 1;
    else resultado.transcritos += 1;
  }

  return resultado;
}
