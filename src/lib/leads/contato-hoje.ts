import type { Lead, WaMessage } from "@/app/derma-lux/leads-types";

/**
 * Guarda contra mandar duas vezes para o mesmo lead.
 *
 * O dono trabalha a fila pelo celular e às vezes abre a mesma clínica por dois
 * caminhos (dois cards, a fila e a busca). Estas duas checagens só avisam:
 * nada aqui bloqueia o envio, que continua sendo decisão dele.
 */

function diaSP(instante: Date | string): string {
  return new Date(instante).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/** Por onde este lead já foi chamado hoje (dia de São Paulo), ou nulo. */
export function chamadoHoje(
  lead: Pick<Lead, "last_outbound_at" | "instagram_sent_at">,
  agora: Date = new Date(),
): "whatsapp" | "instagram" | "ambos" | null {
  const hoje = diaSP(agora);
  const wa = Boolean(lead.last_outbound_at && diaSP(lead.last_outbound_at) === hoje);
  const ig = Boolean(lead.instagram_sent_at && diaSP(lead.instagram_sent_at) === hoje);
  if (wa && ig) return "ambos";
  if (wa) return "whatsapp";
  if (ig) return "instagram";
  return null;
}

/**
 * Texto comparável: sem acento, minúsculo, espaços colapsados e sem a
 * saudação do começo. A saudação muda com a hora ("bom dia" de manhã, "boa
 * tarde" depois), e não pode esconder uma mensagem que é a mesma.
 */
function normalizar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\b(bom dia|boa tarde|boa noite)\b/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * A mensagem já enviada a este lead que é igual ao rascunho, ou nula.
 * Só conta mensagens de saída com texto de verdade (curtas como "ok" não).
 */
export function mensagemJaEnviada(
  rascunho: string,
  mensagens: Pick<WaMessage, "direction" | "body" | "sent_at">[],
): Pick<WaMessage, "direction" | "body" | "sent_at"> | null {
  const alvo = normalizar(rascunho);
  if (alvo.length < 20) return null;
  for (let i = mensagens.length - 1; i >= 0; i--) {
    const m = mensagens[i];
    if (m.direction !== "out" || !m.body) continue;
    const enviado = normalizar(m.body);
    if (enviado === alvo || parecidas(enviado, alvo)) return m;
  }
  return null;
}

/**
 * "Substancialmente igual" (#187): a mesma mensagem com o nome trocado, uma
 * palavra a mais ou a saudação mudada. Compara o conjunto de palavras de 3+
 * letras: 85% ou mais em comum, nos dois sentidos, conta como repetida.
 * Textos curtos ficam de fora (a comparação exata acima cuida deles).
 */
function parecidas(a: string, b: string): boolean {
  const palavras = (t: string) => new Set(t.split(" ").filter((w) => w.length >= 3));
  const pa = palavras(a);
  const pb = palavras(b);
  if (pa.size < 8 || pb.size < 8) return false;
  let comuns = 0;
  for (const w of pa) if (pb.has(w)) comuns += 1;
  return comuns / pa.size >= 0.85 && comuns / pb.size >= 0.85;
}
