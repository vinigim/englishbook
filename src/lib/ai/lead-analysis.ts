import { createHash } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import { jsonSchemaOutputFormat } from "@anthropic-ai/sdk/helpers/json-schema";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Lead, LeadRental, WaMessage } from "@/app/derma-lux/leads-types";
import {
  daysSince,
  ehReacao,
  estadoContato,
  extraFields,
  instagramDoLead,
  leadDisplayName,
  parseSheetDate,
  relativeDays,
  sheetContactDate,
} from "@/app/derma-lux/leads-shared";
import { DRAFT_MODEL, TRIAGE_MODEL, getAnthropic } from "./anthropic";
import { estimateCostUsd, knownModel } from "./cost";
import { comUmaRepeticaoDeSchema } from "./saida-estruturada";
import { precosForaDaTabela } from "@/lib/leads/tabela-precos";
import { PROMPT_VERSION, buildSystemPrompt, type EquipmentInfo } from "./prompt";
import {
  DRAFT_JSON_SCHEMA,
  TRIAGE_JSON_SCHEMA,
  draftSchema,
  triageSchema,
  type DraftOutput,
  type TriageOutput,
} from "./schema";

/** Janela de conversa enviada à IA. */
const MAX_MESSAGES = 60;
const MAX_TRANSCRIPT_CHARS = 12_000;


export type AnalysisInput = {
  lead: Lead;
  messages: WaMessage[];
  rentals: LeadRental[];
  equipment: EquipmentInfo[];
};

export type AnalysisRecord = {
  lead_id: string;
  version: number;
  content_hash: string;
  prompt_version: number;
  stage: TriageOutput["stage"];
  temperature: TriageOutput["temperature"];
  intent: string | null;
  summary: string | null;
  objections: string[];
  equipment_interest: string[];
  specialty: string | null;
  days_since_last_contact: number | null;
  is_existing_customer: boolean | null;
  recommended_action: DraftOutput["recommended_action"] | null;
  draft_message: string | null;
  rationale: string | null;
  confidence: number | null;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cost_usd: number;
};

// ============================================================================
//  Montagem do contexto
// ============================================================================

const MEDIA_LABEL: Record<string, string> = {
  image: "[imagem]",
  audio: "[áudio]",
  video: "[vídeo]",
  document: "[documento]",
  sticker: "[figurinha]",
  location: "[localização]",
  contact: "[contato]",
  other: "[anexo]",
};

/**
 * Transcrição da conversa.
 *
 * Mídia vira rótulo: o binário nunca é baixado nem enviado. Essa é a primeira
 * linha de defesa de LGPD — a regra no prompt é a segunda.
 *
 * A janela corta as mensagens mais antigas, mas SEMPRE preserva o final da
 * conversa, que é onde está a decisão a tomar.
 */
export function buildTranscript(messages: WaMessage[]): string {
  const recentes = messages.slice(-MAX_MESSAGES);

  const linhas = recentes.map((m) => {
    // O canal importa para a IA: resposta no direct pede resposta no direct.
    const canal = m.provider === "instagram" ? " (Instagram)" : "";
    const quem = (m.direction === "in" ? "CLIENTE" : "LUX DERMA") + canal;
    const quando = m.sent_at.slice(0, 10);

    let texto = m.body ?? "";
    if (ehReacao(m)) {
      // Sem isto a reação virava "[anexo] 🙏" e a IA falava de um arquivo.
      texto = `[reagiu com ${texto.trim()} a uma mensagem anterior]`;
    } else if (m.message_type !== "text") {
      const rotulo = MEDIA_LABEL[m.message_type] ?? "[anexo]";
      const legenda = m.caption ?? m.body ?? "";
      texto = legenda ? `${rotulo} ${legenda}` : rotulo;
    }

    return `[${quando}] ${quem}: ${texto}`.trim();
  });

  let transcricao = linhas.join("\n");

  // Corta pelo começo se ainda estiver longa demais.
  if (transcricao.length > MAX_TRANSCRIPT_CHARS) {
    transcricao =
      "(…início da conversa omitido…)\n" +
      transcricao.slice(transcricao.length - MAX_TRANSCRIPT_CHARS);
  }

  return transcricao;
}

function buildContext(input: AnalysisInput): string {
  const { lead, messages, rentals } = input;

  const ultima = messages[messages.length - 1];
  const diasSemContato = daysSince(lead.last_message_at);
  const diasDesdeEntrada = daysSince(lead.last_inbound_at);

  const extras = extraFields(lead.extra);
  const instagram = instagramDoLead(lead);

  // Lead vindo da planilha não tem mensagem, então `last_message_at` é nulo e
  // o modelo ficaria sem qualquer noção de tempo. A data anotada na planilha é
  // a única pista de quando houve contato — e dois meses de silêncio pedem
  // follow-up, não "aguardar resposta".
  const contatoNaPlanilha =
    diasSemContato == null ? sheetContactDate(extras) : null;
  const diasPelaPlanilha = contatoNaPlanilha
    ? daysSince(contatoNaPlanilha.data.toISOString())
    : null;

  // Mesma regra da tela, de propósito: o que o modelo lê como "ele falou por
  // último" tem de ser o que o dono vê marcado no card.
  const esperandoResposta = estadoContato(lead).estado === "devo_responder";

  const contato = [
    `Nome: ${leadDisplayName(lead)}`,
    lead.clinic_name ? `Clínica: ${lead.clinic_name}` : null,
    lead.specialty ? `Especialidade: ${lead.specialty}` : null,
    lead.city ? `Cidade: ${lead.city}${lead.uf ? `/${lead.uf}` : ""}` : null,
    // Sem isto o modelo conclui "não há como falar com esse contato" em lead
    // cujo telefone é fixo — e às vezes é a própria planilha que diz que o
    // número não tem WhatsApp. Aconteceu: ele descartou uma clínica que tinha
    // Instagram, porque o Instagram tinha acabado de ganhar campo próprio e
    // parado de chegar aqui junto com as outras colunas da planilha.
    instagram
      ? `Instagram: @${instagram} — canal alternativo, aberto mesmo quando o telefone não tem WhatsApp.`
      : null,
    // Envio pelo direct não volta em sincronização nenhuma, então esta marca
    // do dono é a ÚNICA forma de o modelo saber que já houve abordagem. Sem
    // ela, um lead que recebeu mensagem semana passada é lido como alguém com
    // quem nunca se falou — e a sugestão volta a ser "faça o primeiro
    // contato", que é justamente o erro.
    lead.instagram_sent_at
      ? `JÁ FOI ABORDADO pelo direct do Instagram há ${daysSince(lead.instagram_sent_at)} dia(s), e não respondeu por ali. Isso não aparece na transcrição do WhatsApp porque o Instagram não sincroniza.`
      : null,
    // Mesmo caso do Instagram: mensagem por outro celular ou ligação (0036).
    lead.contato_fora_em
      ? `JÁ FOI ABORDADO fora deste WhatsApp (outro celular ou ligação) há ${daysSince(lead.contato_fora_em)} dia(s). Essa conversa não aparece na transcrição.`
      : null,
    `Origem do cadastro: ${lead.source}`,
    diasSemContato != null
      ? `Dias desde a última mensagem (qualquer lado): ${diasSemContato}`
      : contatoNaPlanilha && diasPelaPlanilha != null
        ? `Nenhuma mensagem de WhatsApp registrada. Mas a planilha anota, em "${contatoNaPlanilha.chave}", um contato em ${contatoNaPlanilha.data.toISOString().slice(0, 10)} — ou seja, há ${diasPelaPlanilha} dias (${relativeDays(contatoNaPlanilha.data.toISOString())}).`
        : "Nenhuma mensagem registrada",
    diasDesdeEntrada != null
      ? `Dias desde a última mensagem DELE: ${diasDesdeEntrada}`
      : null,
    `Quem falou por último: ${ultima ? (ultima.direction === "in" ? "o cliente" : "nós") : "ninguém"}`,
    esperandoResposta
      ? "ATENÇÃO: o cliente falou por último e ainda não foi respondido."
      : null,
  ]
    .filter(Boolean)
    .join("\n");

  const historico =
    rentals.length > 0
      ? rentals
          .map((r) => {
            const partes = [
              r.date,
              r.equipmentName ?? "equipamento não informado",
              r.price != null ? `R$ ${r.price.toFixed(2)}` : null,
              r.specialty,
            ].filter(Boolean);
            return `- ${partes.join(" · ")}`;
          })
          .join("\n")
      : "- Nenhuma locação registrada na agenda.";

  const transcricao = messages.length
    ? buildTranscript(messages)
    : "(Nenhuma conversa registrada. Este lead veio da planilha de clientes.)";

  // Colunas que vieram da planilha e não têm campo próprio. Costumam trazer
  // justamente o que decide a abordagem: status do último contato, se o
  // número tem WhatsApp, o Instagram da clínica.
  const blocoExtras =
    extras.length > 0
      ? `\n\n<ficha_da_planilha>
${extras
  .map(([chave, valor]) => {
    // Toda data ganha o tempo decorrido ao lado: "17/07/2026" sozinho não
    // diz nada ao modelo, "há 2 meses" diz tudo.
    const data = parseSheetDate(valor);
    return data
      ? `${chave}: ${valor} (${relativeDays(data.toISOString())})`
      : `${chave}: ${valor}`;
  })
  .join("\n")}
</ficha_da_planilha>`
      : "";

  // Instrução escrita pelo dono na tela do lead. Vai no contexto (mensagem do
  // usuário), e não no system, para não quebrar o prefixo em cache nem exigir
  // subir o PROMPT_VERSION — que reanalisaria a base inteira.
  const notas = lead.notes?.trim();
  const blocoNotas = notas
    ? `\n\n<instrucoes_do_dono>
O dono da Lux Derma escreveu isto sobre este lead. Ele conhece o contato melhor
do que a conversa mostra: siga estas instruções na leitura, na escolha da ação e
na mensagem, acima de qualquer inferência sua. Só não valem contra a regra de
privacidade, a de nunca inventar preço, nem contra um pedido da pessoa para não
receber mensagens.

${notas}
</instrucoes_do_dono>`
    : "";

  return `<contato>
${contato}
</contato>

<historico_lux_derma>
${historico}
</historico_lux_derma>${blocoExtras}

<conversa>
${transcricao}
</conversa>${blocoNotas}`;
}

/**
 * Hash do que foi efetivamente enviado à IA.
 *
 * Se a conversa e os dados não mudaram, o hash é o mesmo e reaproveitamos a
 * análise em vez de pagar de novo. PROMPT_VERSION entra no cálculo: mudar o
 * prompt invalida tudo, que é o comportamento desejado.
 */
export function contentHash(input: AnalysisInput): string {
  const partes = [
    String(PROMPT_VERSION),
    input.lead.status,
    input.lead.specialty ?? "",
    input.lead.clinic_name ?? "",
    // Sem isto, corrigir um extra não invalidaria a análise vigente.
    extraFields(input.lead.extra)
      .map(([c, v]) => `${c}=${v}`)
      .join(";"),
    // O Instagram entra no hash SÓ quando existe, e não como campo fixo.
    //
    // Um campo fixo a mais mudaria o hash de todo mundo e mandaria as 379
    // análises para a fila de novo. Assim, só as ~138 que passaram a ter um
    // canal a mais no contexto é que ficam desatualizadas — que são exatamente
    // as que o modelo leria diferente.
    ...(input.lead.instagram ? [`ig=${input.lead.instagram}`] : []),
    // Mesma lógica: só quem tem instrução do dono ganha a marca, e editá-la
    // invalida a análise vigente daquele lead.
    ...(input.lead.notes?.trim() ? [`notas=${input.lead.notes.trim()}`] : []),
    ...(input.lead.contato_fora_em ? [`fora=${input.lead.contato_fora_em}`] : []),
    ...(input.lead.instagram_sent_at
      ? [`igenv=${input.lead.instagram_sent_at}`]
      : []),
    input.rentals
      .map((r) => r.id)
      .sort()
      .join(","),
    input.equipment
      .map((e) => e.name)
      .sort()
      .join(","),
    // Reação marcada à parte pelo mesmo motivo do Instagram: a transcrição
    // passou a descrevê-la como reação em vez de "[anexo]", mas o id da
    // mensagem não mudou. Sem a marca, o hash seguia igual e o lead continuava
    // preso à análise que falava de um arquivo inexistente.
    ...input.messages
      .slice(-MAX_MESSAGES)
      .map((m) => (ehReacao(m) ? `${m.provider_message_id}:reacao` : m.provider_message_id)),
  ];

  return createHash("sha256").update(partes.join("|")).digest("hex");
}

// ============================================================================
//  Chamadas ao modelo
// ============================================================================

type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };

/**
 * `input` é a entrada INTEIRA. A API devolve `input_tokens` só com a parte
 * fora do cache; antes ela ia sozinha para o custo, que ainda descontava dela
 * a leitura do cache — e a análise com cache gravava um custo menor que o
 * real, sem contar a gravação do cache.
 */
function readUsage(message: { usage?: Anthropic.Usage }): Usage {
  const u = message.usage;
  const cacheRead = u?.cache_read_input_tokens ?? 0;
  const cacheWrite = u?.cache_creation_input_tokens ?? 0;
  return {
    input: (u?.input_tokens ?? 0) + cacheRead + cacheWrite,
    output: u?.output_tokens ?? 0,
    cacheRead,
    cacheWrite,
  };
}

/** Soma duas leituras de uso (a tentativa descartada entra no custo). */
function somarUsage(a: Usage, b: Usage): Usage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
  };
}

const USAGE_ZERO: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/**
 * Recusa dos classificadores de segurança: `parsed_output` vem nulo e o erro
 * genérico de formato esconderia o motivo. O Haiku 5.5 não tem fallback no
 * servidor, então a falha só fica clara.
 */
function exigirResposta(message: { stop_reason: string | null }, etapa: string) {
  if (message.stop_reason === "refusal") {
    throw new Error(`${etapa}: o modelo recusou a conversa (filtro de segurança)`);
  }
  if (message.stop_reason === "max_tokens") {
    throw new Error(`${etapa}: a resposta passou do limite de tokens`);
  }
}

async function runTriage(
  system: Anthropic.TextBlockParam[],
  context: string,
): Promise<{ output: TriageOutput; usage: Usage }> {
  const client = getAnthropic();

  // Resposta descartada por falha de schema também é cobrada: entra no custo.
  let descartado = USAGE_ZERO;
  const message = await comUmaRepeticaoDeSchema("triagem", () => client.messages.parse({
    model: TRIAGE_MODEL,
    // O Haiku 5.5 pensa antes de responder, e o pensamento conta no limite.
    max_tokens: 4000,
    system,
    messages: [
      {
        role: "user",
        content: `${context}\n\nClassifique este lead.`,
      },
    ],
    // Classificação: esforço baixo basta, e é o que segura o custo e o tempo.
    output_config: {
      effort: "low",
      format: jsonSchemaOutputFormat(TRIAGE_JSON_SCHEMA),
    },
  }), (d) => { descartado = somarUsage(descartado, readUsage(d)); });
  exigirResposta(message, "triagem");

  const parsed = triageSchema.safeParse(message.parsed_output);
  if (!parsed.success) {
    throw new Error(
      `triagem devolveu formato inesperado: ${parsed.error.issues[0]?.message ?? "sem detalhe"}`,
    );
  }

  return { output: parsed.data, usage: somarUsage(readUsage(message), descartado) };
}

/**
 * Põe na frente da justificativa um aviso quando o rascunho cita valor que não
 * está na tabela. A justificativa aparece logo acima da mensagem na tela, então
 * é onde o dono lê antes de copiar.
 */
function comAvisoDePreco(
  rascunho: string | null,
  justificativa: string | null,
): string | null {
  const fora = rascunho ? precosForaDaTabela(rascunho) : [];
  if (fora.length === 0) return justificativa;
  const aviso = `⚠️ Valor fora da tabela: ${fora.map((v) => `R$ ${v}`).join(", ")} — confira antes de enviar.`;
  return justificativa ? `${aviso} ${justificativa}` : aviso;
}

/**
 * Anexado quando o dono toca em "Gerar mensagem assim mesmo".
 *
 * Sem isto o botão não fazia nada em lead "aguardar" ou "descartar": o modelo
 * seguia a regra do prompt e devolvia draft_message nulo de novo. Vai na
 * mensagem do usuário, e não no system, para não quebrar o prefixo em cache.
 */
const PEDIDO_EXPLICITO = `

O dono pediu explicitamente uma mensagem para este contato. Mantenha em recommended_action e rationale a sua leitura honesta — pode continuar sendo "aguardar" ou "descartar" —, mas draft_message NÃO pode ser null: escreva a melhor mensagem possível. Se o telefone não tem WhatsApp e há Instagram, escreva para o direct do Instagram. A única exceção é a ficha dizer que a pessoa pediu para não receber mensagens.`;

async function runDraft(
  system: Anthropic.TextBlockParam[],
  context: string,
  triage: TriageOutput,
  model: string,
  exigirMensagem = false,
): Promise<{ output: DraftOutput; usage: Usage }> {
  const client = getAnthropic();

  const resumoTriagem = `Leitura da triagem:
- Estágio: ${triage.stage}
- Temperatura: ${triage.temperature}
- Intenção: ${triage.intent}
- Objeções: ${triage.objections.join(", ") || "nenhuma"}
- Equipamentos de interesse: ${triage.equipment_interest.join(", ") || "não identificado"}
- Já é cliente: ${triage.is_existing_customer ? "sim" : "não"}`;

  // Sonnet 5.6 pode devolver `schema_enforcement_failed`: repete uma vez e a
  // tentativa descartada entra no custo.
  let descartado = USAGE_ZERO;
  const message = await comUmaRepeticaoDeSchema("redação", () => client.messages.parse({
    model,
    max_tokens: 4000,
    system,
    thinking: { type: "adaptive" },
    messages: [
      {
        role: "user",
        content: `${context}\n\n${resumoTriagem}\n\nEscolha a ação e escreva a mensagem.${exigirMensagem ? PEDIDO_EXPLICITO : ""}`,
      },
    ],
    output_config: {
      effort: "low",
      format: jsonSchemaOutputFormat(DRAFT_JSON_SCHEMA),
    },
  }), (d) => { descartado = somarUsage(descartado, readUsage(d)); });
  exigirResposta(message, "redação");

  const parsed = draftSchema.safeParse(message.parsed_output);
  if (!parsed.success) {
    throw new Error(
      `redação devolveu formato inesperado: ${parsed.error.issues[0]?.message ?? "sem detalhe"}`,
    );
  }

  return { output: parsed.data, usage: somarUsage(readUsage(message), descartado) };
}

// ============================================================================
//  Orquestração
// ============================================================================

export type AnalyzeOptions = {
  /** Ignora o cache por hash e reanalisa do zero. */
  force?: boolean;
  /** Gera o rascunho mesmo num lead frio (o botão "Gerar mensagem"). */
  forceDraft?: boolean;
  /**
   * O dono pediu a mensagem mesmo discordando da IA ("Gerar mensagem assim
   * mesmo"). `forceDraft` só garante que a redação rode; isto garante que ela
   * devolva texto.
   */
  exigirMensagem?: boolean;
  /**
   * Quem escreve a mensagem nesta chamada.
   *
   * Existe para o dono poder pagar por um modelo melhor no lead que merece,
   * sem trocar o padrão de todo mundo. Vale por clique: o lote nunca recebe
   * isto, então nenhuma escolha esquecida ligada vira fatura surpresa.
   */
  draftModel?: string;
};

export type AnalyzeOutcome =
  | { status: "cached"; analysisId: string }
  | { status: "analyzed"; record: AnalysisRecord }
  | { status: "skipped"; reason: string };

/**
 * Analisa um lead e grava o resultado.
 *
 * Modo econômico: a triagem (modelo barato) roda em todo mundo; a redação
 * (modelo forte) só entra em lead quente ou morno, ou quando o dono pede
 * explicitamente. Lead frio fica classificado e ranqueado, mas não consome o
 * modelo caro só para produzir uma mensagem que ninguém vai mandar.
 */
export async function analyzeLead(
  admin: SupabaseClient,
  input: AnalysisInput,
  options: AnalyzeOptions = {},
): Promise<AnalyzeOutcome> {
  const hash = contentHash(input);

  if (!options.force) {
    const { data: existente } = await admin
      .from("wa_lead_analyses")
      .select("id")
      .eq("lead_id", input.lead.id)
      .eq("content_hash", hash)
      .limit(1)
      .maybeSingle();

    if (existente) {
      // Nada mudou desde a última análise: não há o que pagar de novo.
      await admin
        .from("wa_leads")
        .update({ needs_analysis: false })
        .eq("id", input.lead.id);
      return { status: "cached", analysisId: (existente as { id: string }).id };
    }
  }

  const context = buildContext(input);

  // O bloco estável leva cache_control e vem ANTES do contexto volátil: numa
  // rodada em lote, só a primeira análise paga o prompt inteiro.
  const system: Anthropic.TextBlockParam[] = [
    {
      type: "text",
      text: buildSystemPrompt(input.equipment),
      cache_control: { type: "ephemeral" },
    },
  ];

  const triagem = await runTriage(system, context);

  const valeRascunho =
    options.forceDraft ||
    options.exigirMensagem ||
    triagem.output.temperature === "quente" ||
    triagem.output.temperature === "morno";

  // Modelo desconhecido não entra: o preço dele não está em cost.ts, e a
  // análise gravaria custo zero — número errado num relatório de fatura é pior
  // do que número ausente.
  const modeloRedacao =
    options.draftModel && knownModel(options.draftModel)
      ? options.draftModel
      : DRAFT_MODEL;

  let redacao: { output: DraftOutput; usage: Usage } | null = null;
  if (valeRascunho) {
    redacao = await runDraft(
      system,
      context,
      triagem.output,
      modeloRedacao,
      options.exigirMensagem,
    );
  }

  const custo =
    estimateCostUsd(TRIAGE_MODEL, {
      inputTokens: triagem.usage.input,
      outputTokens: triagem.usage.output,
      cacheReadTokens: triagem.usage.cacheRead,
      cacheWriteTokens: triagem.usage.cacheWrite,
    }) +
    (redacao
      ? estimateCostUsd(modeloRedacao, {
          inputTokens: redacao.usage.input,
          outputTokens: redacao.usage.output,
          cacheReadTokens: redacao.usage.cacheRead,
          cacheWriteTokens: redacao.usage.cacheWrite,
        })
      : 0);

  // Versão seguinte deste lead. A constraint unique (lead_id, version) é a
  // rede caso dois cliques simultâneos tentem gravar a mesma versão.
  const { data: ultima } = await admin
    .from("wa_lead_analyses")
    .select("version")
    .eq("lead_id", input.lead.id)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();

  const version = ((ultima as { version: number } | null)?.version ?? 0) + 1;

  const record: AnalysisRecord = {
    lead_id: input.lead.id,
    version,
    // A tabela tem unique (lead_id, content_hash, model). Uma reanálise forçada
    // do mesmo conteúdo com o mesmo modelo batia nela: a IA era paga, o insert
    // falhava com 23505 e a análise nova era descartada como "concorrente" —
    // o botão "Reanalisar" nunca trocava nada. A versão no sufixo torna o hash
    // único; a busca do cache continua achando a análise original pelo hash puro.
    content_hash: options.force ? `${hash}:forcada:${version}` : hash,
    prompt_version: PROMPT_VERSION,
    stage: triagem.output.stage,
    temperature: triagem.output.temperature,
    intent: triagem.output.intent,
    summary: triagem.output.summary,
    objections: triagem.output.objections,
    equipment_interest: triagem.output.equipment_interest,
    specialty: triagem.output.specialty,
    days_since_last_contact: daysSince(input.lead.last_message_at),
    is_existing_customer: triagem.output.is_existing_customer,
    recommended_action: redacao?.output.recommended_action ?? null,
    draft_message: redacao?.output.draft_message ?? null,
    rationale: comAvisoDePreco(
      redacao?.output.draft_message ?? null,
      redacao?.output.rationale ?? null,
    ),
    confidence: redacao?.output.confidence ?? triagem.output.confidence,
    // O modelo gravado é o que produziu a recomendação final.
    model: redacao ? modeloRedacao : TRIAGE_MODEL,
    input_tokens: triagem.usage.input + (redacao?.usage.input ?? 0),
    output_tokens: triagem.usage.output + (redacao?.usage.output ?? 0),
    cache_read_tokens:
      triagem.usage.cacheRead + (redacao?.usage.cacheRead ?? 0),
    cost_usd: custo,
  };

  const { error } = await admin.from("wa_lead_analyses").insert(record);

  if (error) {
    // 23505: outra requisição gravou esta mesma análise primeiro. Não é falha.
    if (error.code === "23505") {
      return { status: "skipped", reason: "análise concorrente já gravada" };
    }
    throw new Error(`falha ao gravar análise: ${error.message}`);
  }

  await admin
    .from("wa_leads")
    .update({ needs_analysis: false })
    .eq("id", input.lead.id);

  return { status: "analyzed", record };
}
