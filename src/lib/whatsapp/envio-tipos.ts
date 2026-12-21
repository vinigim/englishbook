/**
 * Tipos e regras do envio pelo servidor que a tela também usa. Sem nada de
 * servidor aqui: este arquivo entra no navegador.
 */

export type OrigemEnvio = "manual" | "muse" | "rotina";
export type TipoEnvio = "primeiro_contato" | "conversa" | "teste";
export type StatusDoEnvio = "enviando" | "pendente" | "enviada" | "entregue" | "lida" | "falhou";

export const ORIGENS_ENVIO: OrigemEnvio[] = ["manual", "muse", "rotina"];

/** Mesmo texto, mesmo número, dentro disto: é o mesmo envio. */
export const JANELA_DUPLICADO_MS = 24 * 60 * 60_000;

export type EnvioRegistro = {
  id: string;
  chave: string;
  lead_id: string | null;
  telefone: string;
  texto: string;
  tipo: TipoEnvio;
  origem: OrigemEnvio;
  status: StatusDoEnvio;
  status_evolution: string | null;
  provider_message_id: string | null;
  erro: string | null;
  criado_em: string;
  enviado_em: string | null;
  status_em: string | null;
  liberado_em: string | null;
  liberado_motivo: string | null;
};

const ORDEM: Record<StatusDoEnvio, number> = {
  enviando: 0,
  falhou: 0,
  pendente: 1,
  enviada: 2,
  entregue: 3,
  lida: 4,
};

/** Mesma regra do gatilho da 0043: só anda para a frente. */
export function statusDoEnvioAvanca(atual: StatusDoEnvio, novo: StatusDoEnvio): boolean {
  if (atual === novo) return false;
  if (novo === "falhou") return atual === "enviando" || atual === "pendente";
  return ORDEM[novo] > ORDEM[atual];
}

export const STATUS_ENVIO_ROTULO: Record<StatusDoEnvio, string> = {
  enviando: "🕓 enviando",
  pendente: "🕓 pendente",
  enviada: "✓ enviada",
  entregue: "✓✓ entregue",
  lida: "✓✓ lida",
  falhou: "⚠ falhou",
};

export const STATUS_ENVIO_EXPLICACAO: Record<StatusDoEnvio, string> = {
  enviando: "O servidor está mandando agora.",
  pendente: "Sem confirmação do WhatsApp. Confira a conversa antes de reenviar.",
  enviada: "Um tique: o servidor do WhatsApp recebeu, ainda sem confirmação de entrega.",
  entregue: "Dois tiques: chegou no celular do lead.",
  lida: "Tiques azuis: o lead abriu a conversa.",
  falhou: "A Evolution recusou o envio. Nada saiu.",
};

export const ORIGEM_ROTULO: Record<OrigemEnvio, string> = {
  manual: "manual",
  muse: "Muse",
  rotina: "rotina",
};

/** Precisa de alguém conferir antes de mandar o mesmo texto de novo. */
export function envioSemConfirmacao(e: Pick<EnvioRegistro, "status" | "liberado_em">): boolean {
  return !e.liberado_em && (e.status === "enviando" || e.status === "pendente");
}
