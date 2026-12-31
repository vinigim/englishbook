import {
  estadoContato,
  paraReativar,
  priorityScore,
  situacaoEfetiva,
  temWhatsApp,
  temperaturaEfetiva,
} from "./leads-shared";
import type { Lead, LeadAnalysis, LeadRentals } from "./leads-types";
import { instagramDoLead, leadDisplayName } from "./leads-shared";
import { acharDuplicados } from "@/lib/leads/duplicados";
import { precisaValidar } from "@/lib/leads/qualidade";

/**
 * Fila do dia: o trabalho de leads de hoje, montado às 6h (cron) e guardado em
 * `fila_do_dia` (0032), para a lista ficar parada o dia inteiro e mostrar o
 * progresso ("3 de 15 feitos"). Funções puras: o cron e a tela usam as mesmas.
 *
 * A ordem das seções é a ordem de trabalho combinada com o dono:
 *   1. responder quem escreveu;  2. quentes;  3. retomar contato (cadência);
 *   4. primeiros contatos (WhatsApp, depois Instagram);  5. ex-clientes;
 *   6. por último, quem "respondeu" só com robô da clínica ou com emoji.
 *
 * Um item que sai da fila tem a saída gravada com o motivo
 * (`fila_do_dia_saidas`, 0036): o contador não anda para trás e o lead não
 * volta no mesmo dia, nem numa remontagem.
 */

export const SECOES = [
  "responder",
  "quentes",
  "retomada",
  "retomar",
  "primeiro_whatsapp",
  "primeiro_instagram",
  "reativar",
  "automatica",
] as const;
export type Secao = (typeof SECOES)[number];

export const SECAO_LABEL: Record<Secao, string> = {
  responder: "Responder",
  quentes: "Quentes",
  retomada: "Retomada marcada para hoje",
  retomar: "Retomar contato",
  primeiro_whatsapp: "Primeiro contato pelo WhatsApp",
  primeiro_instagram: "Primeiro contato pelo Instagram",
  reativar: "Reativar ex-cliente",
  automatica: "Resposta automática ou só emoji",
};

export const SECAO_DICA: Record<Secao, string> = {
  responder: "Ele falou por último. Os mais recentes primeiro.",
  quentes: "Cada um precisa de um próximo passo marcado.",
  retomada: "A data de retomada chegou. Faça a próxima ação anotada na ficha.",
  retomar:
    "Sem resposta, e já é dia da próxima mensagem. Abra a ficha e gere a mensagem. Depois da despedida o lead sai da fila sozinho.",
  primeiro_whatsapp: "Não passe de uns 20 contatos novos por dia no WhatsApp.",
  primeiro_instagram: "Pelo direct; depois toque em \"Já enviei pelo Instagram\".",
  reativar: "Alugou há mais de 30 dias e não recebeu nada nosso desde então.",
  automatica:
    "A última mensagem dele é robô da clínica ou só uma reação. Ninguém está esperando resposta: veja por último.",
};

/** Quantos primeiros contatos entram por dia em cada canal. */
export const META_PRIMEIRO_WHATSAPP = 15;
export const META_PRIMEIRO_INSTAGRAM = 10;

/**
 * Limites do dia que o dono controlava na mão: contatos novos no WhatsApp
 * (risco do chip) e directs/follows no Instagram (bloqueio da conta). O painel
 * avisa a partir de `ALERTA_*` e marca o limite quando chega lá.
 */
export const LIMITE_WHATSAPP_NOVOS = 20;
export const ALERTA_WHATSAPP_NOVOS = 17;
export const LIMITE_INSTAGRAM = 10;
export const ALERTA_INSTAGRAM = 8;

/** Tipos de contato que contam nos limites do dia (0037). */
export const TIPOS_LIMITE = ["direct", "follow", "whatsapp_novo"] as const;
export type TipoLimite = (typeof TIPOS_LIMITE)[number];

/**
 * Um contador do dia em duas partes: o que o app viu (marcas e mensagens
 * sincronizadas) e o que o dono registrou como feito fora do app (0037).
 * `fora` é null quando a migração 0037 ainda não rodou.
 */
export type ContagemLimite = { app: number; fora: number | null };
export type LimitesHoje = Record<TipoLimite, ContagemLimite> & {
  /**
   * Follows nas últimas 24 horas, além do total do dia: o limite do Instagram
   * é uma janela móvel, não zera à meia-noite.
   */
  follow24h?: ContagemLimite;
  /** Os "+1 fora do app" de hoje, com hora e canal (0037). */
  registrosFora?: { tipo: TipoLimite; criado_em: string }[];
};

export function totalLimite(c: ContagemLimite): number {
  return c.app + (c.fora ?? 0);
}

/** Por que um item saiu da fila (0036). */
export const MOTIVOS_SAIDA = [
  "mensagem_enviada",
  "respondido",
  "ja_chamei",
  "robo",
  "duplicado",
  "numero_errado",
  "sem_canal",
  "fora_do_jogo",
] as const;
export type MotivoSaida = (typeof MOTIVOS_SAIDA)[number];

export const MOTIVO_SAIDA_LABEL: Record<MotivoSaida, string> = {
  mensagem_enviada: "mensagem enviada",
  respondido: "respondido",
  ja_chamei: "chamei por fora",
  robo: "resposta automática",
  duplicado: "duplicado",
  numero_errado: "número errado",
  sem_canal: "sem canal",
  fora_do_jogo: "tirado do jogo",
};

/** Motivos que o dono escolhe no item ("Tirar da fila…"). Os outros o app deduz. */
export const MOTIVOS_MANUAIS = [
  "ja_chamei",
  "robo",
  "duplicado",
  "numero_errado",
  "sem_canal",
] as const satisfies readonly MotivoSaida[];
export type MotivoManual = (typeof MOTIVOS_MANUAIS)[number];

/**
 * Motivos que valem além do dia: quem saiu como duplicado ou sem canal não
 * volta para a prospecção (retomar e primeiro contato) nos dias seguintes.
 * Continua aparecendo em "Responder" se escrever.
 */
export const MOTIVOS_SEM_PROSPECCAO: readonly MotivoSaida[] = ["duplicado", "sem_canal"];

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
  /** Filas gravadas antes de uma seção existir não a têm: ler com `?? []`. */
  secoes: Partial<Record<Secao, ItemFila[]>>;
  /** Locações nos próximos 7 dias: dia de olhar "Janelas da rota". */
  locacoes_7d: number;
  /** Itens que já saíram hoje, com o motivo (0036). Vazio antes da migração. */
  saidas?: Record<string, MotivoSaida>;
  /**
   * Itens cujo lead não veio na lista da tela, conferidos no banco na hora
   * (`resolverAusentesDaFila`): arquivado depois da montagem, ou não
   * encontrado. A tela mostra o erro com o id e nunca troca por outro nome.
   */
  ausentes?: Record<string, LeadAusente>;
};

export type LeadAusente = "arquivado" | "nao_encontrado";

/** O que a fila precisa saber além dos leads, vindo do banco. */
export type ContextoFila = {
  /** Nossas mensagens de WhatsApp depois da última resposta, por lead. */
  saidasPorLead?: SaidasPorLead;
  /** Leads em "devo responder" cuja última mensagem é robô ou só emoji. */
  semGente?: Set<string>;
  /** Já saíram da fila hoje (remontagem não os recoloca). */
  sairamHoje?: Set<string>;
  /** Saíram como duplicado ou sem canal em algum dia: fora da prospecção. */
  semProspeccao?: Set<string>;
  /**
   * Já receberam a despedida (texto de encerramento) depois da última
   * resposta: a cadência acabou, mesmo com menos de 4 toques contados.
   */
  despedidos?: Set<string>;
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

/**
 * Sábado ou domingo em São Paulo. Até 19/12 era o dia sem fila; agora a fila
 * sai todos os dias, e isto fica para quem precisar saber o dia da semana.
 */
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

/**
 * Nossa saída mais recente por qualquer canal: WhatsApp sincronizado, "Já
 * enviei pelo Instagram" e "Já chamei por fora" (0036). Comparadas como
 * datas: o banco devolve "+00:00" e o navegador grava "Z".
 */
function ultimaSaida(lead: Lead): string | null {
  const datas = [lead.last_outbound_at, lead.instagram_sent_at, lead.contato_fora_em ?? null]
    .filter((d): d is string => d != null)
    .sort((a, b) => new Date(b).getTime() - new Date(a).getTime());
  return datas[0] ?? null;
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
  for (const manual of [lead.instagram_sent_at, lead.contato_fora_em ?? null]) {
    if (manual && depois(manual)) instantes.push(manual);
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

/**
 * Texto de despedida da cadência ("passando só pra encerrar meu contato",
 * "último contato"...). Em 29/12 um lead com a despedida mandada em 21/12
 * voltou à fila como "despedida": a 1ª mensagem saiu antes de uma resposta
 * dele que não está mais na base, e só 3 toques foram contados (#203).
 */
export function pareceDespedida(texto: string | null | undefined): boolean {
  if (!texto) return false;
  const t = texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return (
    /\bencerr(ar|ando|o)\b[^.!?]{0,40}\bcontato\b/.test(t) ||
    /\bultim[oa] (contato|mensagem)\b/.test(t) ||
    /\bnao (vou|quero|volto a) (mais )?(te |lhe )?(incomodar|insistir)\b/.test(t) ||
    /\bnao incomodar mais\b/.test(t)
  );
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

/**
 * Chave de duplicado de cada lead: leads ligados pelo mesmo @, pelos mesmos 8
 * últimos dígitos do telefone ou pelo mesmo nome (`acharDuplicados`) dividem
 * a chave. A fila põe só o primeiro de cada grupo: a mesma clínica ou pessoa
 * não entra duas vezes no mesmo dia.
 */
function chavesDeDuplicado(linhas: LinhaFila[]): Map<string, string> {
  const grupos = acharDuplicados(
    linhas.map((l) => ({
      id: l.lead.id,
      nome: leadDisplayName(l.lead),
      instagram: instagramDoLead(l.lead),
      telefone: l.lead.phone_e164 || null,
    })),
  );
  const chave = new Map<string, string>();
  for (const g of grupos) {
    const raiz = g.leads[0]?.id;
    if (!raiz) continue;
    for (const l of g.leads) chave.set(l.id, raiz);
  }
  return chave;
}

/**
 * Por que este lead não pode receber pitch genérico (primeiro contato ou
 * mensagem da cadência), ou null. Regras do dono:
 *
 *  - retomada_futura: "no momento não" com data de retomada (`snoozed_until`).
 *    Continua na base e volta sozinho quando a data chegar;
 *  - ja_locou: cliente que já locou não recebe apresentação. Vale também
 *    quando o duplicado dele (mesmo @, telefone ou nome) é quem locou;
 *  - nao_claro: "não" claro (a IA recomendou descartar ou marcou perdido), ou
 *    o duplicado dele foi descartado;
 *  - negociacao_quente: quente, ou em negociação ou agendamento. Esse lead
 *    pede o próximo passo da conversa, não pitch: ele vai para "Quentes";
 *  - grupo_abordado: o duplicado dele já recebeu mensagem nossa. A mesma
 *    clínica não recebe a apresentação duas vezes por números diferentes.
 */
export type BloqueioPitch =
  | "retomada_futura"
  | "ja_locou"
  | "nao_claro"
  | "negociacao_quente"
  | "grupo_abordado";

export const BLOQUEIO_PITCH_LABEL: Record<BloqueioPitch, string> = {
  retomada_futura: "retomada marcada para depois",
  ja_locou: "já locou",
  nao_claro: "disse não",
  negociacao_quente: "negociação quente",
  grupo_abordado: "duplicado já abordado",
};

type SinaisDoGrupo = { locou: boolean; disseNao: boolean; abordado: Set<string> };

function disseNao(l: LinhaFila): boolean {
  return (
    situacaoEfetiva(l.lead, l.rentals) === "descartado" ||
    temperaturaEfetiva(l.lead, l.analysis) === "frio_confirmado" ||
    l.analysis?.recommended_action === "descartar" ||
    l.analysis?.stage === "perdido"
  );
}

/** Sinais de cada grupo de duplicados, olhando TODOS os leads (até os fora da fila). */
function sinaisPorGrupo(linhas: LinhaFila[], dup: Map<string, string>): Map<string, SinaisDoGrupo> {
  const sinais = new Map<string, SinaisDoGrupo>();
  for (const l of linhas) {
    const g = dup.get(l.lead.id);
    if (!g) continue;
    const s = sinais.get(g) ?? { locou: false, disseNao: false, abordado: new Set<string>() };
    if (l.rentals?.ultima) s.locou = true;
    if (disseNao(l)) s.disseNao = true;
    if (estadoContato(l.lead).estado !== "nunca_abordado") s.abordado.add(l.lead.id);
    sinais.set(g, s);
  }
  return sinais;
}

/** Número marcado como errado e nenhum Instagram para chamar no lugar. */
function numeroErradoSemOutroCanal(l: LinhaFila): boolean {
  return Boolean(l.lead.numero_errado_em) && !instagramDoLead(l.lead);
}

function retomadaFutura(l: LinhaFila, agora: Date): boolean {
  return Boolean(
    l.lead.snoozed_until && new Date(l.lead.snoozed_until).getTime() > agora.getTime(),
  );
}

/** Quente, ou a IA o vê em negociação ou com data marcada. */
export function emNegociacaoQuente(l: LinhaFila): boolean {
  const t = temperaturaEfetiva(l.lead, l.analysis);
  const etapa = l.analysis?.stage;
  return (
    t === "quente" || t === "quente_confirmado" || etapa === "negociacao" || etapa === "agendado"
  );
}

export function bloqueioDePitch(
  l: LinhaFila,
  agora: Date,
  grupo?: SinaisDoGrupo,
): BloqueioPitch | null {
  if (retomadaFutura(l, agora)) return "retomada_futura";
  if (l.rentals?.ultima || grupo?.locou) return "ja_locou";
  if (disseNao(l) || grupo?.disseNao) return "nao_claro";
  if (emNegociacaoQuente(l)) return "negociacao_quente";
  if (grupo && [...grupo.abordado].some((id) => id !== l.lead.id)) return "grupo_abordado";
  return null;
}

/** Aceita o argumento antigo (só o Map de saídas), como antes do 0036. */
function comoContexto(ctx: ContextoFila | SaidasPorLead | undefined): ContextoFila {
  if (!ctx) return {};
  return ctx instanceof Map ? { saidasPorLead: ctx } : ctx;
}

export function montarFila(
  linhas: LinhaFila[],
  locacoes7d: number,
  agora: Date = new Date(),
  contexto?: ContextoFila | SaidasPorLead,
): FilaDoDia {
  const ctx = comoContexto(contexto);
  const saidasPorLead = ctx.saidasPorLead ?? new Map<string, string[]>();
  const semGente = ctx.semGente ?? new Set<string>();
  const sairamHoje = ctx.sairamHoje ?? new Set<string>();
  const semProspeccao = ctx.semProspeccao ?? new Set<string>();
  const despedidos = ctx.despedidos ?? new Set<string>();

  const usados = new Set<string>();
  // Número errado sem Instagram não tem por onde ser chamado (#203).
  const vivos = linhas.filter(
    (l) => !fora(l) && !sairamHoje.has(l.lead.id) && !numeroErradoSemOutroCanal(l),
  );

  // Duplicados: o primeiro do grupo que entrar ocupa a vaga do grupo inteiro.
  // Os grupos saem de TODOS os leads, e não só dos vivos: o duplicado
  // descartado ou que já locou também trava o pitch do outro.
  const dup = chavesDeDuplicado(linhas);
  const sinais = sinaisPorGrupo(linhas, dup);
  const semPitch = (l: LinhaFila) => {
    const g = dup.get(l.lead.id);
    return bloqueioDePitch(l, agora, g ? sinais.get(g) : undefined) !== null;
  };
  const gruposUsados = new Set<string>();
  const livre = (l: LinhaFila) => {
    if (usados.has(l.lead.id)) return false;
    const g = dup.get(l.lead.id);
    return !g || !gruposUsados.has(g);
  };
  const pega = (l: LinhaFila) => {
    usados.add(l.lead.id);
    const g = dup.get(l.lead.id);
    if (g) gruposUsados.add(g);
    return { leadId: l.lead.id };
  };
  const porPrioridade = (a: LinhaFila, b: LinhaFila) =>
    priorityScore(b.lead, b.analysis) - priorityScore(a.lead, a.analysis);
  const maisRecenteDele = (a: LinhaFila, b: LinhaFila) =>
    String(b.lead.last_inbound_at ?? "").localeCompare(String(a.lead.last_inbound_at ?? ""));

  // 1. Responder: o mais recente primeiro — quem escreveu ontem ainda está
  // com o assunto na cabeça. Robô da clínica e emoji solto ficam para o fim
  // (seção "automatica"): ninguém está esperando resposta ali.
  // Número errado: quem respondeu foi outra pessoa. Retomada marcada para
  // depois: o dono já combinou quando voltar a falar (#203).
  const devoResponder = vivos
    .filter((l) => estadoContato(l.lead).estado === "devo_responder")
    .filter((l) => !l.lead.numero_errado_em && !retomadaFutura(l, agora));
  const responder = devoResponder
    .filter((l) => !semGente.has(l.lead.id))
    .filter(livre)
    .sort(maisRecenteDele)
    .map(pega);

  // 2. Quentes que não estão em "responder".
  const quentes = vivos
    .filter(livre)
    .filter((l) => !semGente.has(l.lead.id))
    // Em negociação ou com data marcada também: esse lead não recebe pitch
    // da cadência (bloqueioDePitch) e precisa do próximo passo aqui.
    .filter((l) => !disseNao(l) && !retomadaFutura(l, agora))
    .filter(emNegociacaoQuente)
    .sort(porPrioridade)
    .map(pega);

  // 2b. Retomadas vencidas: a data de retomada chegou (nos últimos 30 dias)
  // e nada nosso saiu depois dela. Entram aqui mesmo com a cadência
  // esgotada: foi o dono quem marcou a data. Quem disse "não" fica fora.
  const limiteRetomada = agora.getTime() - 30 * 86_400_000;
  const retomada = vivos
    .filter(livre)
    .filter((l) => {
      const quando = l.lead.snoozed_until ? new Date(l.lead.snoozed_until).getTime() : NaN;
      if (Number.isNaN(quando) || quando > agora.getTime() || quando < limiteRetomada) return false;
      const saida = ultimaSaida(l.lead);
      return !saida || new Date(saida).getTime() < quando;
    })
    .filter((l) => !disseNao(l))
    .sort((a, b) => String(a.lead.snoozed_until).localeCompare(String(b.lead.snoozed_until)))
    .map((l) => ({
      ...pega(l),
      etapa: l.lead.proxima_acao?.trim().slice(0, 60) || "retomar",
    }));

  // 3. Retomar: a última palavra foi nossa, ele nunca respondeu depois, e já
  // venceu a próxima mensagem da cadência. A etapa sai do número de toques
  // sem resposta, não dos dias. Depois do 4º toque o lead sai daqui. Cliente
  // ativo fica de fora (a conversa dele não é prospecção).
  const retomar = vivos
    .filter(livre)
    .filter((l) => !semProspeccao.has(l.lead.id))
    .filter((l) => !despedidos.has(l.lead.id))
    .filter((l) => situacaoEfetiva(l.lead, l.rentals) !== "cliente")
    .filter((l) => !semPitch(l))
    .filter((l) => {
      const e = estadoContato(l.lead);
      return e.estado === "aguardando_ele" && e.canal !== null;
    })
    // A cadência do WhatsApp não segue num número errado (#203).
    .filter((l) => !(l.lead.numero_errado_em && estadoContato(l.lead).canal === "whatsapp"))
    // Celular ou @ de média confiança só volta a ser usado depois do aprovar
    // do dono (tela "Qualidade dos dados").
    .filter((l) => {
      const canal = estadoContato(l.lead).canal;
      if (canal === "instagram") {
        // DM bloqueada pela conta (#212): a cadência pelo direct não tem como sair.
        return !l.lead.instagram_dm_bloqueada_em && !precisaValidar(l.lead, "instagram");
      }
      return !precisaValidar(l.lead, "celular");
    })
    .map((l) => ({ l, prox: proximoToque(l.lead, saidasPorLead.get(l.lead.id), agora) }))
    .filter((x): x is { l: LinhaFila; prox: NonNullable<typeof x.prox> } => x.prox !== null)
    .sort((a, b) => b.prox.diasDoPrimeiro - a.prox.diasDoPrimeiro)
    .filter(({ l }) => livre(l))
    .map(({ l, prox }) => ({ ...pega(l), etapa: prox.etapa }));

  // 4. Primeiros contatos: os de maior prioridade, até a meta do dia. Quem já
  // alugou fica de fora mesmo sem mensagem registrada (regra do dono: cliente
  // que já locou não recebe mensagem de apresentação). Quem não tem canal
  // válido (sem WhatsApp confirmado e sem @) não entra: não é chamável.
  const nunca = vivos
    .filter((l) => !semProspeccao.has(l.lead.id))
    .filter((l) => estadoContato(l.lead).estado === "nunca_abordado")
    .filter((l) => !l.rentals?.ultima)
    .filter((l) => !semPitch(l))
    .sort(porPrioridade);
  const primeiroWhatsapp: ItemFila[] = [];
  for (const l of nunca) {
    if (primeiroWhatsapp.length >= META_PRIMEIRO_WHATSAPP) break;
    if (temWhatsApp(l.lead) === true && !precisaValidar(l.lead, "celular") && livre(l)) {
      primeiroWhatsapp.push(pega(l));
    }
  }
  const primeiroInstagram: ItemFila[] = [];
  for (const l of nunca) {
    if (primeiroInstagram.length >= META_PRIMEIRO_INSTAGRAM) break;
    if (
      temWhatsApp(l.lead) === false &&
      instagramDoLead(l.lead) &&
      !l.lead.instagram_sent_at &&
      !l.lead.instagram_dm_bloqueada_em &&
      !precisaValidar(l.lead, "instagram") &&
      livre(l)
    ) {
      primeiroInstagram.push(pega(l));
    }
  }

  // 5. Ex-clientes (regra da fila "Reativar ex-cliente").
  // Reativar é para quem já locou, então só as outras travas valem aqui:
  // retomada marcada para depois e "não" claro (dele ou do duplicado).
  const reativar = vivos
    .filter((l) => livre(l) && paraReativar(l.lead, l.rentals, agora))
    .filter((l) => {
      const g = dup.get(l.lead.id);
      const b = bloqueioDePitch(
        { ...l, rentals: null },
        agora,
        g ? { ...sinais.get(g)!, locou: false, abordado: new Set() } : undefined,
      );
      return b !== "retomada_futura" && b !== "nao_claro";
    })
    .sort((a, b) => (b.rentals?.total_brl ?? 0) - (a.rentals?.total_brl ?? 0))
    .filter(livre)
    .map(pega);

  // 6. Robô ou emoji: no fim, para conferir quando sobrar tempo.
  const automatica = devoResponder
    .filter((l) => semGente.has(l.lead.id))
    .filter(livre)
    .sort(maisRecenteDele)
    .map(pega);

  return {
    dia: hojeSP(agora),
    gerada_em: agora.toISOString(),
    secoes: {
      responder,
      quentes,
      retomada,
      retomar,
      primeiro_whatsapp: primeiroWhatsapp,
      primeiro_instagram: primeiroInstagram,
      reativar,
      automatica,
    },
    locacoes_7d: locacoes7d,
  };
}

/**
 * Este item já foi feito hoje, e por quê? Só por fato registrado: mensagem
 * nossa (WhatsApp sincronizado, "Já enviei pelo Instagram", "Já chamei por
 * fora") depois da montagem da fila, a resposta dada, ou o lead tirado do
 * jogo (descartado, frio confirmado, arquivado).
 *
 * É a dedução da tela. Assim que ela acontece, a tela grava a saída
 * (`fila_do_dia_saidas`), e dali em diante vale a gravação: se o lead voltar
 * a "devo responder" ou sair de "frio confirmado", o item continua feito.
 */
export function motivoFeito(
  linha: LinhaFila | undefined,
  secao: Secao,
  geradaEm: string,
): MotivoSaida | null {
  if (!linha) return "fora_do_jogo"; // arquivado ou juntado a outro desde a montagem
  if (fora(linha)) return "fora_do_jogo";
  const saida = ultimaSaida(linha.lead);
  if (saida && new Date(saida).getTime() > new Date(geradaEm).getTime()) {
    const porFora = linha.lead.contato_fora_em;
    return porFora && porFora === saida ? "ja_chamei" : "mensagem_enviada";
  }
  if (secao === "responder" || secao === "automatica") {
    return estadoContato(linha.lead).estado !== "devo_responder" ? "respondido" : null;
  }
  return null;
}

export function itemFeito(
  linha: LinhaFila | undefined,
  secao: Secao,
  geradaEm: string,
): boolean {
  return motivoFeito(linha, secao, geradaEm) !== null;
}

export type NuncaAbordados = {
  total: number;
  /** O WhatsApp confirmou a conta (ou já houve conversa) e o número não está marcado errado. */
  comWhatsApp: number;
  /** Sem WhatsApp, mas com @ do Instagram. */
  soInstagram: number;
  /** Número ainda não verificado no WhatsApp e sem @: pode virar chamável. */
  naoVerificados: number;
  /** Sem WhatsApp e sem @: não é chamável. */
  semCanal: number;
};

/**
 * Quantos leads nunca abordados restam, por canal. Mesma regra da fila:
 * fora do jogo e quem já alugou não contam.
 */
export function contarNuncaAbordados(linhas: LinhaFila[]): NuncaAbordados {
  const r: NuncaAbordados = { total: 0, comWhatsApp: 0, soInstagram: 0, naoVerificados: 0, semCanal: 0 };
  for (const l of linhas) {
    if (fora(l) || l.rentals?.ultima) continue;
    if (estadoContato(l.lead).estado !== "nunca_abordado") continue;
    r.total += 1;
    const wa = temWhatsApp(l.lead);
    const ig = instagramDoLead(l.lead) && !l.lead.instagram_nao_encontrado_em;
    if (wa === true) r.comWhatsApp += 1;
    else if (ig) r.soInstagram += 1;
    else if (wa === null) r.naoVerificados += 1;
    else r.semCanal += 1;
  }
  return r;
}

/** Texto curto do resumo, para o aviso das 6h. */
export function resumoTexto(fila: FilaDoDia): string {
  const n = (s: Secao) => fila.secoes[s]?.length ?? 0;
  const partes = [
    `responder ${n("responder")}`,
    `quentes ${n("quentes")}`,
    ...(n("retomada") ? [`retomadas ${n("retomada")}`] : []),
    `retomar ${n("retomar")}`,
    `primeiro contato ${n("primeiro_whatsapp")} WhatsApp + ${n("primeiro_instagram")} Instagram`,
  ];
  if (n("reativar")) partes.push(`ex-clientes ${n("reativar")}`);
  if (n("automatica")) partes.push(`robô ou emoji ${n("automatica")}`);
  if (fila.locacoes_7d) partes.push(`${fila.locacoes_7d} locação(ões) em 7 dias: ver Janelas da rota`);
  return `Fila do dia ${fila.dia.split("-").reverse().join("/")}: ${partes.join(" · ")}.`;
}
