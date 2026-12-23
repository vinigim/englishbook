import type { SupabaseClient } from "@supabase/supabase-js";
import { waJidPhone, waPhoneKey } from "@/lib/leads/phone";
import { CODIGO_NA_MENSAGEM } from "@/app/derma-lux/janela-link";
import type { AtualizacaoStatus, NormalizedMessage, StatusEnvio } from "./provider";
import { contaComoEnviada, statusAvanca } from "./status";
import { statusDoEnvioAvanca, type StatusDoEnvio } from "./envio-tipos";

/**
 * Grava mensagens normalizadas no banco.
 *
 * Usado tanto pelo webhook (mensagens novas) quanto pelo backfill (histórico),
 * porque os dois precisam exatamente das mesmas garantias:
 *
 *  - idempotência: a constraint unique (provider, provider_message_id) faz com
 *    que reprocessar o mesmo evento não duplique nada;
 *  - deduplicação por phone_key, para que o mesmo médico com e sem o 9º dígito
 *    caia numa conversa só;
 *  - os carimbos de last_*_at nunca andam para trás, o que importa porque o
 *    backfill traz mensagens antigas depois que o webhook já viu as recentes.
 */

export type IngestResult = {
  leadsCriados: number;
  leadsAtualizados: number;
  mensagensGravadas: number;
  ignoradas: number;
  /**
   * Mensagens descartadas porque o interlocutor não tem telefone discável —
   * na prática, conversas que só existem como LID. Contadas à parte de
   * `ignoradas` (grupos) para que o backfill possa dizer quantas conversas
   * ficaram de fora, em vez de o dono descobrir pelo total que não fecha.
   */
  telefoneInvalido: number;
};

type ExistingLead = {
  id: string;
  phone_key: string;
  display_name: string | null;
  first_seen_at: string | null;
  last_message_at: string | null;
  last_inbound_at: string | null;
  last_outbound_at: string | null;
  source: string;
  needs_analysis: boolean;
};

const vazio: IngestResult = {
  leadsCriados: 0,
  leadsAtualizados: 0,
  mensagensGravadas: 0,
  ignoradas: 0,
  telefoneInvalido: 0,
};

/** As mensagens de um número, e o que elas dizem sobre o lead. */
type GrupoDeMensagens = {
  phoneKey: string;
  phoneE164: string;
  chatId: string;
  pushName: string | null;
  primeira: string | null;
  ultima: string | null;
  ultimaEntrada: string | null;
  ultimaSaida: string | null;
  temEntrada: boolean;
  mensagens: NormalizedMessage[];
};

/** Maior de duas datas ISO, tolerando nulos. */
function maisRecente(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

/** Menor de duas datas ISO, tolerando nulos. */
function maisAntiga(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a < b ? a : b;
}

export async function ingestMessages(
  admin: SupabaseClient,
  provider: string,
  messages: NormalizedMessage[],
): Promise<IngestResult> {
  if (messages.length === 0) return { ...vazio };

  const resultado: IngestResult = { ...vazio };

  // Grupos não viram lead: uma conversa de grupo não é um lead comercial, e
  // misturá-los poluiria o radar inteiro.
  const relevantes = messages.filter((m) => {
    if (m.isGroup) {
      resultado.ignoradas += 1;
      return false;
    }
    return true;
  });

  if (relevantes.length === 0) return resultado;

  // ---------------------------------------------------------------- agrupar
  const grupos = new Map<string, GrupoDeMensagens>();

  for (const msg of relevantes) {
    // Rede de segurança, com o mesmo libphonenumber da importação de planilha.
    //
    // Um JID que não conhecemos — LID sem telefone ao lado, formato novo de
    // alguma versão futura — sai daqui como uma sequência de dígitos que
    // PARECE telefone. Sem validar, cada um desses vira um lead fantasma que
    // nunca se funde com o contato certo. É exatamente o que aconteceu na
    // primeira sincronização real, e é barato impedir.
    const phoneE164 = waJidPhone(msg.phoneE164);
    if (!phoneE164) {
      resultado.telefoneInvalido += 1;
      continue;
    }

    const phoneKey = waPhoneKey(phoneE164);
    if (!phoneKey) {
      resultado.ignoradas += 1;
      continue;
    }

    let g = grupos.get(phoneKey);
    if (!g) {
      g = {
        phoneKey,
        phoneE164,
        chatId: msg.chatId,
        pushName: null,
        primeira: null,
        ultima: null,
        ultimaEntrada: null,
        ultimaSaida: null,
        temEntrada: false,
        mensagens: [],
      };
      grupos.set(phoneKey, g);
    }

    g.mensagens.push(msg);
    g.primeira = maisAntiga(g.primeira, msg.sentAt);
    g.ultima = maisRecente(g.ultima, msg.sentAt);

    if (msg.direction === "in") {
      g.temEntrada = true;
      g.ultimaEntrada = maisRecente(g.ultimaEntrada, msg.sentAt);
      // Só a mensagem recebida traz o nome que a pessoa escolheu no WhatsApp.
      //
      // Mas nem todo pushName é nome. Nas cópias cruas do histórico, o
      // WhatsApp preenche o campo com o PRÓPRIO LID ("24515790798917"), e
      // gravar isso como display_name apaga o nome que veio da planilha — o
      // lead passa a se chamar por um número, na tela e na busca.
      //
      // Nome de gente tem letra. Sem letra, não é nome.
      if (msg.pushName && /\p{L}/u.test(msg.pushName)) {
        g.pushName = msg.pushName;
      }
    } else if (contaComoEnviada(msg.status)) {
      // Mensagem com relógio (pendente) ou recusada (falhou) não é "mandei":
      // não pode tirar o lead de "nunca abordado" nem contar no limite do dia.
      // Quando o tique chegar, aplicarStatus() acerta o carimbo.
      g.ultimaSaida = maisRecente(g.ultimaSaida, msg.sentAt);
    }

    // O E.164 mais completo vence: se o WhatsApp mandou sem o 9º dígito mas a
    // planilha tinha com, queremos guardar a forma discável.
    if (phoneE164.length > g.phoneE164.length) g.phoneE164 = phoneE164;
  }

  await juntarNumerosAnteriores(admin, grupos);

  const chaves = [...grupos.keys()];

  // -------------------------------------------------------- ler o que existe
  const existentes = new Map<string, ExistingLead>();
  const { data: existentesData, error: selectErr } = await admin
    .from("wa_leads")
    .select(
      "id, phone_key, display_name, first_seen_at, last_message_at, last_inbound_at, last_outbound_at, source, needs_analysis",
    )
    .in("phone_key", chaves);

  if (selectErr) throw new Error(`falha ao ler leads: ${selectErr.message}`);
  for (const row of (existentesData ?? []) as ExistingLead[]) {
    existentes.set(row.phone_key, row);
  }

  // ------------------------------------------------------------ gravar leads
  const payloadLeads = [...grupos.values()].map((g) => {
    const prev = existentes.get(g.phoneKey);

    return {
      phone_key: g.phoneKey,
      phone_e164: g.phoneE164,
      wa_jid: g.chatId,
      // O nome do WhatsApp só preenche quando ainda não temos um.
      display_name: prev?.display_name ?? g.pushName ?? null,
      source: prev
        ? prev.source === "whatsapp"
          ? "whatsapp"
          : "ambos"
        : "whatsapp",
      first_seen_at: maisAntiga(prev?.first_seen_at ?? null, g.primeira),
      last_message_at: maisRecente(prev?.last_message_at ?? null, g.ultima),
      last_inbound_at: maisRecente(
        prev?.last_inbound_at ?? null,
        g.ultimaEntrada,
      ),
      last_outbound_at: maisRecente(
        prev?.last_outbound_at ?? null,
        g.ultimaSaida,
      ),
      // Mensagem recebida torna a análise obsoleta. Mensagem NOSSA nova também
      // (#187): sem isso, depois de mandar a apresentação a ficha seguia
      // sugerindo a mesma apresentação como "próxima mensagem". "Nova" é mais
      // recente que o last_outbound_at gravado, para o backfill de histórico
      // antigo não marcar tudo de novo.
      //
      // O campo é escrito SEMPRE, nunca por spread condicional. Num upsert em
      // lote, o PostgREST monta um único INSERT com a união das colunas de
      // todos os objetos e preenche com NULL quem não trouxe a chave — o
      // default da coluna não se aplica. Com needs_analysis sendo NOT NULL,
      // um lote misturando lead com e sem mensagem recebida estourava a
      // constraint. Foi o que quebrou a recuperação de 3.995 mensagens.
      needs_analysis:
        g.temEntrada || saidaNova(prev?.last_outbound_at ?? null, g.ultimaSaida)
          ? true
          : (prev?.needs_analysis ?? true),
    };
  });

  const { data: leadsGravados, error: upsertErr } = await admin
    .from("wa_leads")
    .upsert(payloadLeads, { onConflict: "phone_key" })
    .select("id, phone_key");

  if (upsertErr) throw new Error(`falha ao gravar leads: ${upsertErr.message}`);

  const idPorChave = new Map<string, string>();
  for (const row of (leadsGravados ?? []) as { id: string; phone_key: string }[]) {
    idPorChave.set(row.phone_key, row.id);
  }

  resultado.leadsCriados = chaves.filter((k) => !existentes.has(k)).length;
  resultado.leadsAtualizados = chaves.filter((k) => existentes.has(k)).length;

  // ------------------------------------------------------- gravar mensagens
  const payloadMensagens: Record<string, unknown>[] = [];

  for (const g of grupos.values()) {
    const leadId = idPorChave.get(g.phoneKey);
    if (!leadId) {
      resultado.ignoradas += g.mensagens.length;
      continue;
    }

    for (const msg of g.mensagens) {
      payloadMensagens.push({
        lead_id: leadId,
        provider,
        provider_message_id: msg.providerMessageId,
        chat_id: msg.chatId,
        direction: msg.direction,
        message_type: msg.type,
        body: msg.body,
        caption: msg.caption,
        media_url: msg.mediaUrl,
        media_mime: msg.mediaMime,
        sent_at: msg.sentAt,
        raw: msg.raw ?? null,
        // Sempre presentes, mesmo nulos: num upsert em lote o PostgREST usa a
        // união das colunas (ver needs_analysis acima).
        status: msg.direction === "out" ? (msg.status ?? null) : null,
        status_em: msg.direction === "out" && msg.status ? new Date().toISOString() : null,
      });
    }
  }

  // ignoreDuplicates faz o insert virar "on conflict do nothing": reprocessar
  // o mesmo evento é inofensivo, que é o que o webhook e o backfill precisam.
  let semColunaStatus = false;
  for (const lote of emLotes(payloadMensagens, 500)) {
    const gravar = (linhas: Record<string, unknown>[]) =>
      admin
        .from("wa_messages")
        .upsert(linhas, {
          onConflict: "provider,provider_message_id",
          ignoreDuplicates: true,
        })
        .select("id");

    let { data, error } = await gravar(
      semColunaStatus ? lote.map(semStatus) : lote,
    );
    // Sem a migração 0039 as colunas de status não existem. Não é motivo para
    // perder a mensagem: grava sem elas, como antes.
    if (error && !semColunaStatus && colunaStatusAusente(error.message)) {
      semColunaStatus = true;
      ({ data, error } = await gravar(lote.map(semStatus)));
    }

    if (error) throw new Error(`falha ao gravar mensagens: ${error.message}`);
    resultado.mensagensGravadas += (data ?? []).length;
  }

  // A mesma mensagem pode voltar com um tique novo (o backfill relê o
  // histórico, a conferência relê as recentes). O upsert acima não mexe em
  // linha existente, então o status anda por aqui.
  if (!semColunaStatus) {
    const tiques = relevantes
      .filter((m) => m.direction === "out" && m.status)
      .map((m) => ({ providerMessageId: m.providerMessageId, status: m.status as StatusEnvio }));
    if (tiques.length > 0) await aplicarStatus(admin, provider, tiques);
  }

  await registrarRespostasDeJanela(admin, grupos.values(), idPorChave);
  await soltarMarcaDeResposta(admin, grupos.values(), existentes, idPorChave);

  return resultado;
}

/**
 * A marca do dono em `resposta_manual` ("é robô", "é gente", "nunca
 * respondeu") corrige a leitura da ÚLTIMA mensagem dele. Quando chega uma
 * mensagem nova dele, a marca fica velha: a "humana" posta sobre a resposta da
 * secretária escondia o robô de encerramento que veio depois, e a "automática"
 * posta sobre um robô escondia a pessoa que respondeu em seguida. Mensagem
 * nova recebida solta a marca, e a regra volta a decidir até o dono marcar de
 * novo.
 *
 * Só conta mensagem mais nova que a última que já tínhamos: reprocessar o
 * histórico (backfill) não mexe em marca nenhuma.
 */
async function soltarMarcaDeResposta(
  admin: SupabaseClient,
  grupos: Iterable<GrupoDeMensagens>,
  existentes: Map<string, ExistingLead>,
  idPorChave: Map<string, string>,
): Promise<void> {
  const ids: string[] = [];
  for (const g of grupos) {
    if (!g.ultimaEntrada) continue;
    const prev = existentes.get(g.phoneKey);
    if (!prev) continue;
    const antes = prev.last_inbound_at ? new Date(prev.last_inbound_at).getTime() : null;
    if (antes != null && new Date(g.ultimaEntrada).getTime() <= antes) continue;
    const id = idPorChave.get(g.phoneKey);
    if (id) ids.push(id);
  }
  if (ids.length === 0) return;

  const { error } = await admin
    .from("wa_leads")
    .update({ resposta_manual: null })
    .in("id", ids)
    .not("resposta_manual", "is", null);
  // Sem a 0029 a coluna não existe; não é motivo para perder a mensagem.
  if (error) console.error("[ingest] soltar marca de resposta:", error.message);
}

/**
 * Número que um lead já usou (`telefones_anteriores`, 0031) continua sendo
 * dele: o grupo daquele número passa para a chave atual do lead, em vez de
 * virar um lead novo. É o que permite trocar o fixo pelo celular sem que a
 * próxima mensagem do fixo recrie o lead antigo.
 *
 * O telefone e o JID gravados continuam os do lead (o número novo) — a
 * mensagem do número velho não desfaz a troca.
 *
 * Sem a migração a coluna não existe; aí nada é juntado, como antes.
 */
async function juntarNumerosAnteriores(
  admin: SupabaseClient,
  grupos: Map<string, GrupoDeMensagens>,
) {
  const chaves = [...grupos.keys()];
  if (chaves.length === 0) return;

  const { data, error } = await admin
    .from("wa_leads")
    .select("phone_key, phone_e164, wa_jid, telefones_anteriores")
    .overlaps("telefones_anteriores", chaves);
  if (error) {
    if (!/telefones_anteriores/.test(error.message)) {
      console.error("[wa-ingest] números anteriores:", error.message);
    }
    return;
  }

  for (const lead of (data ?? []) as {
    phone_key: string;
    phone_e164: string;
    wa_jid: string | null;
    telefones_anteriores: string[];
  }[]) {
    for (const antiga of lead.telefones_anteriores) {
      const velho = grupos.get(antiga);
      if (!velho) continue;
      grupos.delete(antiga);

      const atual = grupos.get(lead.phone_key);
      if (!atual) {
        grupos.set(lead.phone_key, {
          ...velho,
          phoneKey: lead.phone_key,
          phoneE164: lead.phone_e164,
          chatId: lead.wa_jid ?? velho.chatId,
        });
        continue;
      }
      atual.mensagens.push(...velho.mensagens);
      atual.primeira = maisAntiga(atual.primeira, velho.primeira);
      atual.ultima = maisRecente(atual.ultima, velho.ultima);
      atual.ultimaEntrada = maisRecente(atual.ultimaEntrada, velho.ultimaEntrada);
      atual.ultimaSaida = maisRecente(atual.ultimaSaida, velho.ultimaSaida);
      atual.temEntrada ||= velho.temEntrada;
      atual.pushName ??= velho.pushName;
    }
  }
}

/**
 * Mensagem recebida com "Código: K7P3QX" veio do link de uma janela
 * (`/j/<codigo>`). Grava na oferta quando e de qual lead ela chegou — quase
 * sempre outro registro, porque o lead do Instagram costuma não ter o
 * WhatsApp na planilha.
 *
 * Só a primeira resposta conta, então o backfill reprocessar a mesma mensagem
 * não muda nada. Falha aqui não derruba a ingestão: a mensagem já está
 * gravada, e a oferta é um extra (pode nem existir a tabela, antes da 0023).
 */
async function registrarRespostasDeJanela(
  admin: SupabaseClient,
  grupos: Iterable<{ phoneKey: string; mensagens: NormalizedMessage[] }>,
  idPorChave: Map<string, string>,
) {
  for (const g of grupos) {
    const leadId = idPorChave.get(g.phoneKey);
    if (!leadId) continue;
    for (const msg of g.mensagens) {
      if (msg.direction !== "in") continue;
      const achado = (msg.body ?? msg.caption ?? "").match(CODIGO_NA_MENSAGEM);
      if (!achado) continue;
      const { error } = await admin
        .from("janela_ofertas")
        .update({ respondida_em: msg.sentAt, resposta_lead_id: leadId })
        .eq("codigo", achado[1].toUpperCase())
        .is("respondida_em", null);
      if (error) console.error("[wa-ingest] resposta de janela:", error.message);
    }
  }
}

function emLotes<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function semStatus(linha: Record<string, unknown>): Record<string, unknown> {
  const { status: _s, status_em: _e, ...resto } = linha;
  return resto;
}

function colunaStatusAusente(mensagem: string): boolean {
  return /status(_em)?/.test(mensagem) && /column|coluna|schema cache/i.test(mensagem);
}

export type ResultadoStatus = {
  /** Mensagens cujo status andou. */
  atualizadas: number;
  /** Mensagens que passaram a contar como enviadas (eram pendentes ou falhas). */
  passaramAContar: number;
  /** Envios do Radar (wa_envios) cujo status andou. */
  envios: number;
};

/**
 * Aplica tiques novos a mensagens nossas já gravadas.
 *
 * O status só anda para a frente (entregue não volta a enviada). Quando uma
 * mensagem que estava pendente ou falha passa a enviada ou entregue, o
 * `last_outbound_at` do lead é acertado, porque a ingestão não o tinha
 * contado.
 *
 * O envio do Radar (wa_envios) com o mesmo id anda junto. Isso vale para o
 * envio de teste, que não vira mensagem de lead e por isso não passa pelo
 * gatilho da 0043.
 *
 * Mensagem que ainda não está no banco fica sem o tique aqui. O tique pode
 * chegar antes da mensagem (chegou: entregue 0,4 s antes da linha existir), e
 * a mensagem chega com um status mais atrasado. Por isso, depois de gravar
 * mensagens nossas, chame aplicarTiquesGuardados(), que relê os tiques que já
 * vieram pelo webhook.
 */
export async function aplicarStatus(
  admin: SupabaseClient,
  provider: string,
  tiques: AtualizacaoStatus[],
): Promise<ResultadoStatus> {
  const resultado: ResultadoStatus = { atualizadas: 0, passaramAContar: 0, envios: 0 };
  if (tiques.length === 0) return resultado;

  // Vários tiques da mesma mensagem: vale o mais avançado.
  const porId = new Map<string, StatusEnvio>();
  for (const t of tiques) {
    const atual = porId.get(t.providerMessageId) ?? null;
    if (atual === null || statusAvanca(atual, t.status)) porId.set(t.providerMessageId, t.status);
  }

  type Linha = {
    id: string;
    provider_message_id: string;
    status: StatusEnvio | null;
    lead_id: string | null;
    sent_at: string;
  };
  const linhas: Linha[] = [];
  for (const lote of emLotes([...porId.keys()], 200)) {
    const { data, error } = await admin
      .from("wa_messages")
      .select("id, provider_message_id, status, lead_id, sent_at")
      .eq("provider", provider)
      .eq("direction", "out")
      .in("provider_message_id", lote);
    if (error) {
      console.error("[ingest] ler status:", error.message);
      return resultado;
    }
    linhas.push(...((data ?? []) as Linha[]));
  }

  const idsPorStatus = new Map<StatusEnvio, string[]>();
  const saidaPorLead = new Map<string, string>();
  for (const l of linhas) {
    const novo = porId.get(l.provider_message_id);
    if (!novo || !statusAvanca(l.status, novo)) continue;
    (idsPorStatus.get(novo) ?? idsPorStatus.set(novo, []).get(novo)!).push(l.id);
    if (l.lead_id && !contaComoEnviada(l.status) && contaComoEnviada(novo)) {
      resultado.passaramAContar += 1;
      saidaPorLead.set(l.lead_id, maisRecente(saidaPorLead.get(l.lead_id) ?? null, l.sent_at)!);
    }
  }

  const agora = new Date().toISOString();
  for (const [status, ids] of idsPorStatus) {
    for (const lote of emLotes(ids, 200)) {
      const { error } = await admin
        .from("wa_messages")
        .update({ status, status_em: agora })
        .in("id", lote);
      if (error) console.error("[ingest] gravar status:", error.message);
      else resultado.atualizadas += lote.length;
    }
  }

  resultado.envios = await aplicarStatusNosEnvios(admin, porId);

  // Carimbo do lead: nunca anda para trás.
  for (const [leadId, sentAt] of saidaPorLead) {
    const { error } = await admin
      .from("wa_leads")
      .update({ last_outbound_at: sentAt })
      .eq("id", leadId)
      .or(`last_outbound_at.is.null,last_outbound_at.lt."${sentAt}"`);
    if (error) console.error("[ingest] acertar última saída:", error.message);
  }

  return resultado;
}

/**
 * Anda o status dos envios do Radar que têm esses ids da Evolution. Só para a
 * frente, pela mesma regra do gatilho. Sem a tabela (sem a migração 0043),
 * não faz nada.
 */
async function aplicarStatusNosEnvios(
  admin: SupabaseClient,
  porId: Map<string, StatusEnvio>,
): Promise<number> {
  let andaram = 0;
  const agora = new Date().toISOString();
  for (const lote of emLotes([...porId.keys()], 200)) {
    const { data, error } = await admin
      .from("wa_envios")
      .select("id, status, provider_message_id")
      .in("provider_message_id", lote);
    if (error) {
      console.error("[ingest] ler envios:", error.message);
      return andaram;
    }
    for (const e of (data ?? []) as { id: string; status: StatusDoEnvio; provider_message_id: string }[]) {
      const novo = porId.get(e.provider_message_id) as StatusDoEnvio | undefined;
      if (!novo || !statusDoEnvioAvanca(e.status, novo)) continue;
      const { error: erro } = await admin
        .from("wa_envios")
        .update({ status: novo, status_em: agora })
        .eq("id", e.id);
      if (erro) console.error("[ingest] gravar status do envio:", erro.message);
      else andaram += 1;
    }
  }
  return andaram;
}

/** Quanto tempo para trás procurar tiques que chegaram antes da mensagem. */
const JANELA_TIQUES_GUARDADOS_MS = 2 * 24 * 60 * 60_000;

/**
 * Reaplica tiques que já chegaram pelo webhook ("messages.update") para
 * mensagens nossas que acabaram de ser gravadas ou enviadas.
 *
 * O tique pode chegar antes da própria mensagem: aplicarStatus() não acha a
 * linha e o tique se perde, e a mensagem entra com um status mais atrasado.
 * Todo evento do webhook já fica em wa_webhook_events antes de ser
 * processado, então basta reler os dessas mensagens. Só lê o banco; nada vai
 * para a Evolution.
 */
export async function aplicarTiquesGuardados(
  admin: SupabaseClient,
  provider: string,
  providerMessageIds: string[],
  lerTiques: (payload: unknown) => AtualizacaoStatus[],
): Promise<ResultadoStatus | null> {
  const ids = [...new Set(providerMessageIds.filter(Boolean))];
  if (ids.length === 0) return null;
  const desde = new Date(Date.now() - JANELA_TIQUES_GUARDADOS_MS).toISOString();
  const tiques: AtualizacaoStatus[] = [];
  for (const lote of emLotes(ids, 100)) {
    const { data, error } = await admin
      .from("wa_webhook_events")
      .select("payload")
      .eq("provider", provider)
      .eq("event_type", "messages.update")
      .gte("received_at", desde)
      .in("payload->data->>keyId", lote);
    if (error) {
      console.error("[ingest] ler tiques guardados:", error.message);
      return null;
    }
    const querem = new Set(lote);
    for (const linha of (data ?? []) as { payload: unknown }[]) {
      for (const t of lerTiques(linha.payload)) {
        if (querem.has(t.providerMessageId)) tiques.push(t);
      }
    }
  }
  if (tiques.length === 0) return null;
  return aplicarStatus(admin, provider, tiques);
}

/** Há mensagem nossa mais recente que a última saída já gravada no lead? */
function saidaNova(gravada: string | null, ultimaSaida: string | null): boolean {
  if (!ultimaSaida) return false;
  if (!gravada) return true;
  return new Date(ultimaSaida).getTime() > new Date(gravada).getTime();
}
