import {
  estadoContato,
  paraReativar,
  priorityScore,
  situacaoEfetiva,
  temWhatsApp,
  temperaturaEfetiva,
} from "./leads-shared";
import type { Lead, LeadAnalysis, LeadRentals } from "./leads-types";
import { instagramDoLead } from "./leads-shared";

/**
 * Fila do dia: o trabalho de leads de hoje, montado às 6h (cron) e guardado em
 * `fila_do_dia` (0032), para a lista ficar parada o dia inteiro e mostrar o
 * progresso ("3 de 15 feitos"). Funções puras: o cron e a tela usam as mesmas.
 *
 * A ordem das seções é a ordem de trabalho combinada com o dono:
 *   1. responder quem escreveu;  2. quentes;  3. retomar contato (cadência);
 *   4. primeiros contatos (WhatsApp, depois Instagram);  5. ex-clientes.
 */

export const SECOES = [
  "responder",
  "quentes",
  "retomar",
  "primeiro_whatsapp",
  "primeiro_instagram",
  "reativar",
] as const;
export type Secao = (typeof SECOES)[number];

export const SECAO_LABEL: Record<Secao, string> = {
  responder: "Responder",
  quentes: "Quentes",
  retomar: "Retomar contato",
  primeiro_whatsapp: "Primeiro contato pelo WhatsApp",
  primeiro_instagram: "Primeiro contato pelo Instagram",
  reativar: "Reativar ex-cliente",
};

export const SECAO_DICA: Record<Secao, string> = {
  responder: "Ele falou por último. Os mais recentes primeiro.",
  quentes: "Cada um precisa de um próximo passo marcado.",
  retomar:
    "Sem resposta, e já é dia da próxima mensagem. Abra a ficha e gere a mensagem. Depois da despedida o lead sai da fila sozinho.",
  primeiro_whatsapp: "Não passe de uns 20 contatos novos por dia no WhatsApp.",
  primeiro_instagram: "Pelo direct; depois toque em \"Já enviei pelo Instagram\".",
  reativar: "Alugou há mais de 30 dias e não recebeu nada nosso desde então.",
};

/** Quantos primeiros contatos entram por dia em cada canal. */
export const META_PRIMEIRO_WHATSAPP = 15;
export const META_PRIMEIRO_INSTAGRAM = 10;

/**
 * Cadência combinada (e seguida pela IA, que conta as mensagens na conversa):
 * 1º toque = primeiro contato; 2ª aos 4 dias, 3ª aos 10, despedida (4º toque)
 * aos 20 — dias contados do 1º toque sem resposta. Depois do 4º toque o lead
 * sai de "Retomar contato".
 */
export const DIAS_SEGUNDA = 4;
export const DIAS_TERCEIRA = 10;
export const DIAS_DESPEDIDA = 20;
/** Último toque da cadência (a despedida). */
export const TOQUES_MAX = 4;
/** Intervalo mínimo entre dois toques, mesmo com a cadência atrasada. */
export const DIAS_MIN_ENTRE_TOQUES = DIAS_SEGUNDA;

export type ItemFila = {
  leadId: string;
  /** "2ª mensagem", "despedida"... — só em "retomar". */
  etapa?: string;
};

export type FilaDoDia = {
  /** aaaa-mm-dd em São Paulo. */
  dia: string;
  gerada_em: string;
  secoes: Record<Secao, ItemFila[]>;
  /** Locações nos próximos 7 dias: dia de olhar "Janelas da rota". */
  locacoes_7d: number;
};

export type LinhaFila = {
  lead: Lead;
  analysis: LeadAnalysis | null;
  rentals: LeadRentals | null;
};

/**
 * Horários (ISO) das nossas mensagens de WhatsApp mandadas DEPOIS da última
 * resposta do lead (ou todas, se ele nunca respondeu), por lead. Vem de
 * `wa_messages` (direction = 'out'); só os leads em "aguardando ele" precisam.
 */
export type SaidasPorLead = Map<string, string[]>;

/** Sábado ou domingo em São Paulo: sem fila (o dono trabalha leads só em dias úteis). */
export function fimDeSemanaSP(agora: Date = new Date()): boolean {
  const dia = agora.toLocaleDateString("en-US", { timeZone: "America/Sao_Paulo", weekday: "short" });
  return dia === "Sat" || dia === "Sun";
}

/** Data de hoje em São Paulo, aaaa-mm-dd. */
export function hojeSP(agora: Date = new Date()): string {
  return agora.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

function fora(l: LinhaFila): boolean {
  return (
    l.lead.archived ||
    l.lead.is_group ||
    situacaoEfetiva(l.lead, l.rentals) === "descartado" ||
    temperaturaEfetiva(l.lead, l.analysis) === "frio_confirmado"
  );
}

function ultimaSaida(lead: Lead): string | null {
  const a = lead.last_outbound_at;
  const b = lead.instagram_sent_at;
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

/** Dia (aaaa-mm-dd) em São Paulo de um instante. */
function diaSP(iso: string): string {
  return new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

export type Toques = {
  /** Quantos toques nossos sem resposta: dias distintos com mensagem nossa. */
  n: number;
  /** Instante do 1º toque sem resposta (de onde a cadência conta). */
  primeiro: string;
};

/**
 * Toques sem resposta. Um toque é um DIA com mensagem nossa, não uma
 * mensagem: a tabela de preços sai em várias bolhas, e duas mensagens no mesmo
 * dia continuam sendo uma tentativa. Conta o WhatsApp (`saidas`, já filtradas
 * para depois da última resposta) e o "Já enviei pelo Instagram".
 *
 * Sem nada registrado (contadores do lead à frente das mensagens
 * sincronizadas), vale um toque na nossa última saída: se o lead está em
 * "aguardando ele", ao menos uma mensagem nossa existe.
 */
export function contarToques(lead: Lead, saidas: string[] | undefined): Toques | null {
  const resposta = lead.last_inbound_at ? new Date(lead.last_inbound_at).getTime() : null;
  const depois = (iso: string) => resposta === null || new Date(iso).getTime() > resposta;

  const instantes = (saidas ?? []).filter(depois);
  if (lead.instagram_sent_at && depois(lead.instagram_sent_at)) {
    instantes.push(lead.instagram_sent_at);
  }
  if (instantes.length === 0) {
    const ultima = ultimaSaida(lead);
    if (!ultima) return null;
    instantes.push(ultima);
  }

  instantes.sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
  const dias = new Set(instantes.map(diaSP));
  return { n: dias.size, primeiro: instantes[0] };
}

/** Etapa da PRÓXIMA mensagem, pelo número de toques já dados; null = acabou. */
export function etapaRetomar(toques: number): string | null {
  if (toques >= TOQUES_MAX) return null;
  if (toques >= 3) return "despedida";
  if (toques === 2) return "3ª mensagem";
  return "2ª mensagem";
}

/** Dias desde o 1º toque para a próxima mensagem vencer. */
function prazoDoToque(toques: number): number {
  if (toques >= 3) return DIAS_DESPEDIDA;
  if (toques === 2) return DIAS_TERCEIRA;
  return DIAS_SEGUNDA;
}

/**
 * Próxima mensagem de "Retomar contato", ou null se ainda não venceu ou se a
 * cadência acabou. Vence quando passou o prazo desde o 1º toque E pelo menos
 * `DIAS_MIN_ENTRE_TOQUES` desde o último: com a cadência atrasada, a 3ª não
 * sai no dia seguinte à 2ª.
 */
export function proximoToque(
  lead: Lead,
  saidas: string[] | undefined,
  agora: Date = new Date(),
): { etapa: string; diasDoPrimeiro: number } | null {
  const ultima = ultimaSaida(lead);
  if (!ultima) return null;
  const t = contarToques(lead, saidas);
  if (!t) return null;
  const etapa = etapaRetomar(t.n);
  if (!etapa) return null;

  const dias = (iso: string) => Math.floor((agora.getTime() - new Date(iso).getTime()) / 86_400_000);
  const diasDoPrimeiro = dias(t.primeiro);
  if (dias(ultima) < DIAS_MIN_ENTRE_TOQUES) return null;
  if (diasDoPrimeiro < prazoDoToque(t.n)) return null;
  return { etapa, diasDoPrimeiro };
}

export function montarFila(
  linhas: LinhaFila[],
  locacoes7d: number,
  agora: Date = new Date(),
  saidasPorLead: SaidasPorLead = new Map(),
): FilaDoDia {
  const usados = new Set<string>();
  const pega = (l: LinhaFila) => {
    usados.add(l.lead.id);
    return { leadId: l.lead.id };
  };
  const vivos = linhas.filter((l) => !fora(l));
  const porPrioridade = (a: LinhaFila, b: LinhaFila) =>
    priorityScore(b.lead, b.analysis) - priorityScore(a.lead, a.analysis);

  // 1. Responder: o mais recente primeiro — quem escreveu ontem ainda está
  // com o assunto na cabeça.
  const responder = vivos
    .filter((l) => estadoContato(l.lead).estado === "devo_responder")
    .sort((a, b) =>
      String(b.lead.last_inbound_at ?? "").localeCompare(String(a.lead.last_inbound_at ?? "")),
    )
    .map(pega);

  // 2. Quentes que não estão em "responder".
  const quentes = vivos
    .filter((l) => !usados.has(l.lead.id))
    .filter((l) => {
      const t = temperaturaEfetiva(l.lead, l.analysis);
      return t === "quente" || t === "quente_confirmado";
    })
    .sort(porPrioridade)
    .map(pega);

  // 3. Retomar: a última palavra foi nossa, ele nunca respondeu depois, e já
  // venceu a próxima mensagem da cadência. A etapa sai do número de toques
  // sem resposta, não dos dias: antes, quem recebeu uma mensagem há 20 dias
  // aparecia como "despedida", e quem recebeu a despedida voltava em 4 dias
  // como "2ª mensagem". Depois do 4º toque o lead sai daqui. Cliente ativo
  // fica de fora (a conversa dele não é prospecção).
  const retomar = vivos
    .filter((l) => !usados.has(l.lead.id))
    .filter((l) => situacaoEfetiva(l.lead, l.rentals) !== "cliente")
    .filter((l) => {
      const e = estadoContato(l.lead);
      return e.estado === "aguardando_ele" && e.canal !== null;
    })
    .map((l) => ({ l, prox: proximoToque(l.lead, saidasPorLead.get(l.lead.id), agora) }))
    .filter((x): x is { l: LinhaFila; prox: NonNullable<typeof x.prox> } => x.prox !== null)
    .sort((a, b) => b.prox.diasDoPrimeiro - a.prox.diasDoPrimeiro)
    .map(({ l, prox }) => ({ ...pega(l), etapa: prox.etapa }));

  // 4. Primeiros contatos: os de maior prioridade, até a meta do dia. Quem já
  // alugou fica de fora mesmo sem mensagem registrada (a conversa pode ter
  // sido por ligação ou num WhatsApp não sincronizado): regra do dono, cliente
  // que já locou não recebe mensagem de apresentação. Ex-cliente volta pela
  // seção "Reativar ex-cliente", com o texto de quem já conhece a Lux.
  const nunca = vivos
    .filter((l) => !usados.has(l.lead.id))
    .filter((l) => estadoContato(l.lead).estado === "nunca_abordado")
    .filter((l) => !l.rentals?.ultima)
    .sort(porPrioridade);
  const primeiroWhatsapp = nunca
    .filter((l) => temWhatsApp(l.lead) === true)
    .slice(0, META_PRIMEIRO_WHATSAPP)
    .map(pega);
  const primeiroInstagram = nunca
    .filter(
      (l) =>
        !usados.has(l.lead.id) &&
        temWhatsApp(l.lead) === false &&
        instagramDoLead(l.lead) &&
        !l.lead.instagram_sent_at,
    )
    .slice(0, META_PRIMEIRO_INSTAGRAM)
    .map(pega);

  // 5. Ex-clientes (regra da fila "Reativar ex-cliente").
  const reativar = vivos
    .filter((l) => !usados.has(l.lead.id) && paraReativar(l.lead, l.rentals, agora))
    .sort((a, b) => (b.rentals?.total_brl ?? 0) - (a.rentals?.total_brl ?? 0))
    .map(pega);

  return {
    dia: hojeSP(agora),
    gerada_em: agora.toISOString(),
    secoes: {
      responder,
      quentes,
      retomar,
      primeiro_whatsapp: primeiroWhatsapp,
      primeiro_instagram: primeiroInstagram,
      reativar,
    },
    locacoes_7d: locacoes7d,
  };
}

/**
 * Este item já foi feito hoje? Só por fato registrado, como em "De quem é a
 * bola": mensagem nossa (WhatsApp sincronizado ou "Já enviei pelo Instagram")
 * depois da montagem da fila, ou o dono tirou o lead do jogo (descartado,
 * frio confirmado, arquivado).
 */
export function itemFeito(
  linha: LinhaFila | undefined,
  secao: Secao,
  geradaEm: string,
): boolean {
  if (!linha) return true; // arquivado ou apagado desde a montagem
  if (fora(linha)) return true;
  // Como datas, e não como texto: o banco devolve "+00:00" e a fila guarda
  // "Z"; comparar as strings só funcionava por coincidência de formato.
  const saida = ultimaSaida(linha.lead);
  if (saida && new Date(saida).getTime() > new Date(geradaEm).getTime()) return true;
  if (secao === "responder") {
    return estadoContato(linha.lead).estado !== "devo_responder";
  }
  return false;
}

/**
 * Directs de Instagram marcados como enviados hoje ("Já enviei pelo
 * Instagram"), em qualquer lead, dentro ou fora da fila. É o que dá para
 * contar contra o limite diário da conta: os follows não passam pelo painel.
 */
export function directsHoje(
  leads: Pick<Lead, "instagram_sent_at">[],
  agora: Date = new Date(),
): number {
  const hoje = hojeSP(agora);
  return leads.filter((l) => l.instagram_sent_at && hojeSP(new Date(l.instagram_sent_at)) === hoje)
    .length;
}

/** Texto curto do resumo, para o aviso das 6h. */
export function resumoTexto(fila: FilaDoDia): string {
  const n = (s: Secao) => fila.secoes[s].length;
  const partes = [
    `responder ${n("responder")}`,
    `quentes ${n("quentes")}`,
    `retomar ${n("retomar")}`,
    `primeiro contato ${n("primeiro_whatsapp")} WhatsApp + ${n("primeiro_instagram")} Instagram`,
  ];
  if (n("reativar")) partes.push(`ex-clientes ${n("reativar")}`);
  if (fila.locacoes_7d) partes.push(`${fila.locacoes_7d} locação(ões) em 7 dias: ver Janelas da rota`);
  return `Fila do dia ${fila.dia.split("-").reverse().join("/")}: ${partes.join(" · ")}.`;
}
