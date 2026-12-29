import type { SupabaseClient } from "@supabase/supabase-js";
import { isAiConfigured } from "@/lib/ai/anthropic";
import { analyzeLead } from "@/lib/ai/lead-analysis";
import { loadAnalysisInput, loadEquipment } from "@/lib/ai/load-input";
import { getLeadsParaExportar } from "@/app/derma-lux/leads-data";
import { estadoContato } from "@/app/derma-lux/leads-shared";
import {
  DIAS_MIN_ENTRE_TOQUES,
  hojeSP,
  montarFila,
  MOTIVOS_SEM_PROSPECCAO,
  SECOES,
  type FilaDoDia,
  type LinhaFila,
  type MotivoSaida,
  type SaidasPorLead,
  pareceDespedida,
} from "@/app/derma-lux/fila-do-dia";
import { semGenteEsperando } from "@/lib/leads/resposta-automatica";
import { exigirFilaValida } from "@/lib/leads/fila-validacao";
import { getWhatsAppProvider } from "@/lib/whatsapp";

/**
 * Monta e grava a Fila do dia (0032). Chamado pelo cron das 6h e pelo botão
 * "Montar agora" do Radar. Sempre com a service role: o cron não tem sessão.
 *
 * Também deixa a IA em dia com os leads DA FILA que estão pendentes de
 * análise — e só com eles: são poucos por dia, e é a fila que o dono vai
 * abrir. A análise roda como no botão do Radar (triagem sempre; redação só
 * para quente/morno), então o custo é o de sempre. Teto de tempo abaixo do
 * corte da Vercel; o que não couber fica para o botão "Analisar pendentes".
 */

const LIMITE_ANALISE_MS = 35_000;
/** Números verificados no WhatsApp antes de montar: poucos, como o botão da tela. */
const LOTE_VERIFICACAO = 25;
const LIMITE_VERIFICACAO_MS = 10_000;
const LOTE_IDS = 150;
const PAGINA = 1000;

/**
 * Nossas mensagens de WhatsApp depois da última resposta de cada lead, para a
 * fila contar os toques da cadência. Só os leads em "aguardando ele" cuja
 * última saída já tem o intervalo mínimo: os outros não podem entrar em
 * "Retomar contato" hoje. Paginado: um lote de leads pode passar de 1.000
 * mensagens, e o PostgREST corta aí sem avisar.
 */
async function carregarSaidas(
  admin: SupabaseClient,
  linhas: LinhaFila[],
  agora: Date,
): Promise<{ saidas: SaidasPorLead; despedidos: Set<string> }> {
  const corte = agora.getTime() - DIAS_MIN_ENTRE_TOQUES * 86_400_000;
  const respostaPorLead = new Map<string, number | null>();
  for (const { lead } of linhas) {
    const e = estadoContato(lead);
    if (e.estado !== "aguardando_ele" || !e.desde) continue;
    if (new Date(e.desde).getTime() > corte) continue;
    respostaPorLead.set(
      lead.id,
      lead.last_inbound_at ? new Date(lead.last_inbound_at).getTime() : null,
    );
  }

  const ids = [...respostaPorLead.keys()];
  const saidas: SaidasPorLead = new Map();
  const despedidos = new Set<string>();
  for (let i = 0; i < ids.length; i += LOTE_IDS) {
    const lote = ids.slice(i, i + LOTE_IDS);
    for (let de = 0; ; de += PAGINA) {
      const { data, error } = await admin
        .from("wa_messages")
        .select("lead_id, sent_at, body")
        .in("lead_id", lote)
        .eq("direction", "out")
        .order("lead_id", { ascending: true })
        .order("sent_at", { ascending: true })
        .order("id", { ascending: true })
        .range(de, de + PAGINA - 1);
      if (error) throw new Error(`mensagens enviadas: ${error.message}`);
      for (const m of (data ?? []) as { lead_id: string; sent_at: string; body: string | null }[]) {
        const resposta = respostaPorLead.get(m.lead_id);
        if (resposta != null && new Date(m.sent_at).getTime() <= resposta) continue;
        if (pareceDespedida(m.body)) despedidos.add(m.lead_id);
        const lista = saidas.get(m.lead_id);
        if (lista) lista.push(m.sent_at);
        else saidas.set(m.lead_id, [m.sent_at]);
      }
      if (!data || data.length < PAGINA) break;
    }
  }
  return { saidas, despedidos };
}

/**
 * Antes de montar: pergunta ao WhatsApp se os nunca abordados ainda não
 * verificados têm conta. Sem isto, o lead da planilha só entrava no "Primeiro
 * contato pelo WhatsApp" no dia seguinte ao clique em "Verificar números" — em
 * 15/12, 9 dos 10 com WhatsApp foram verificados às 8h, depois da fila das 6h.
 *
 * Mesma regra do botão: poucos por vez (consultar muito número é padrão de
 * spam), e quem o provedor não respondeu fica como estava. Falhar aqui não
 * impede a fila: ela sai com o que já se sabe.
 */
async function verificarNuncaAbordados(admin: SupabaseClient): Promise<number> {
  const provider = getWhatsAppProvider();
  if (!provider.checkNumbers) return 0;
  try {
    const { data, error } = await admin
      .from("wa_leads")
      .select("id, phone_e164")
      .eq("archived", false)
      .eq("is_group", false)
      .is("whatsapp_verificado_em", null)
      .is("wa_jid", null)
      .is("last_inbound_at", null)
      .is("last_outbound_at", null)
      .or("status.is.null,status.neq.descartado")
      .order("created_at")
      .limit(LOTE_VERIFICACAO);
    if (error) throw new Error(error.message);
    const leads = (data ?? []).filter((l) => l.phone_e164);
    if (leads.length === 0) return 0;

    const respostas = await Promise.race([
      provider.checkNumbers([...new Set<string>(leads.map((l) => l.phone_e164 as string))]),
      new Promise<Record<string, boolean>>((resolve) =>
        setTimeout(() => resolve({}), LIMITE_VERIFICACAO_MS),
      ),
    ]);

    const agora = new Date().toISOString();
    let n = 0;
    for (const existe of [true, false]) {
      const ids = leads.filter((l) => respostas[l.phone_e164 as string] === existe).map((l) => l.id);
      if (ids.length === 0) continue;
      const { error: e } = await admin
        .from("wa_leads")
        .update({ whatsapp_existe: existe, whatsapp_verificado_em: agora })
        .in("id", ids);
      if (e) throw new Error(e.message);
      n += ids.length;
    }
    return n;
  } catch (e) {
    console.error("[fila-do-dia] verificar números:", e instanceof Error ? e.message : e);
    return 0;
  }
}

/**
 * Leads em "devo responder" cuja última mensagem é robô da clínica ou só uma
 * reação (`semGenteEsperando`), mais os que o dono marcou como resposta
 * automática. A marca "humana" do dono vence a regra.
 */
async function carregarSemGente(
  admin: SupabaseClient,
  linhas: LinhaFila[],
): Promise<Set<string>> {
  const semGente = new Set<string>();
  const candidatos: string[] = [];
  for (const { lead } of linhas) {
    if (estadoContato(lead).estado !== "devo_responder") continue;
    if (lead.resposta_manual === "automatica") semGente.add(lead.id);
    else if (lead.resposta_manual !== "humana") candidatos.push(lead.id);
  }

  for (let i = 0; i < candidatos.length; i += LOTE_IDS) {
    const lote = candidatos.slice(i, i + LOTE_IDS);
    const { data, error } = await admin
      .from("wa_latest_messages")
      .select("id, lead_id, direction, body, message_type")
      .in("lead_id", lote);
    if (error) throw new Error(`últimas mensagens: ${error.message}`);
    const ultimas = (data ?? []) as {
      id: string;
      lead_id: string;
      direction: string;
      body: string | null;
      message_type: string | null;
    }[];

    // "other" sem texto pode ser botão de robô ou álbum de fotos: só a chave
    // da mensagem crua diz qual.
    const semTexto = ultimas.filter((m) => m.message_type === "other" && !m.body).map((m) => m.id);
    const albuns = new Set<string>();
    if (semTexto.length > 0) {
      const { data: crus, error: e } = await admin
        .from("wa_messages")
        .select("id, album:raw->message->albumMessage")
        .in("id", semTexto);
      if (e) throw new Error(`mensagens sem texto: ${e.message}`);
      for (const m of (crus ?? []) as { id: string; album: unknown }[]) {
        if (m.album != null) albuns.add(m.id);
      }
    }

    for (const m of ultimas) {
      if (m.direction !== "in") continue;
      if (semGenteEsperando({ ...m, album: albuns.has(m.id) })) semGente.add(m.lead_id);
    }
  }
  return semGente;
}

/**
 * Saídas gravadas da fila (0036): as de hoje não voltam numa remontagem, e
 * duplicado / sem canal ficam fora da prospecção nos dias seguintes. Sem a
 * migração, segue como antes.
 */
async function carregarSaidasDaFila(
  admin: SupabaseClient,
  hoje: string,
): Promise<{ sairamHoje: Set<string>; semProspeccao: Set<string> }> {
  const sairamHoje = new Set<string>();
  const semProspeccao = new Set<string>();
  for (let de = 0; ; de += PAGINA) {
    const { data, error } = await admin
      .from("fila_do_dia_saidas")
      .select("dia, lead_id, motivo")
      .or(`dia.eq.${hoje},motivo.in.(${MOTIVOS_SEM_PROSPECCAO.join(",")})`)
      .order("dia", { ascending: true })
      .order("lead_id", { ascending: true })
      .range(de, de + PAGINA - 1);
    if (error) {
      if (/fila_do_dia_saidas/.test(error.message)) break;
      throw new Error(`saídas da fila: ${error.message}`);
    }
    for (const r of (data ?? []) as { dia: string; lead_id: string; motivo: MotivoSaida }[]) {
      if (r.dia === hoje) sairamHoje.add(r.lead_id);
      if (MOTIVOS_SEM_PROSPECCAO.includes(r.motivo)) semProspeccao.add(r.lead_id);
    }
    if (!data || data.length < PAGINA) break;
  }
  return { sairamHoje, semProspeccao };
}

export type ResultadoFila = {
  fila: FilaDoDia;
  analisados: number;
  custoUsd: number;
  pendentesNaFila: number;
  /**
   * A fila de hoje já estava gravada (por outra montagem: botão ou cron
   * repetido) e foi mantida como está. Montar de novo trocaria a lista inteira
   * com o dono no meio do trabalho — foi o que aconteceu em 21/12, 06h11 e
   * 06h15.
   */
  jaExistia: boolean;
};

async function lerFilaGravada(admin: SupabaseClient, dia: string): Promise<FilaDoDia | null> {
  const { data, error } = await admin
    .from("fila_do_dia")
    .select("dia, gerada_em, secoes, locacoes_7d")
    .eq("dia", dia)
    .maybeSingle();
  if (error) {
    throw new Error(
      /fila_do_dia/.test(error.message) ? "Falta rodar a migração 0032 no Supabase." : error.message,
    );
  }
  return (data as FilaDoDia | null) ?? null;
}

export async function gerarFilaDoDia(
  admin: SupabaseClient,
  origem: "cron" | "manual",
): Promise<ResultadoFila> {
  const inicio = Date.now();
  const agora = new Date();
  const hoje = hojeSP(agora);

  // Uma fila por dia, montada uma vez. Se já existe, fica como está.
  const existente = await lerFilaGravada(admin, hoje);
  if (existente) {
    console.log(
      `[fila-do-dia] ${origem}: fila de ${hoje} já montada às ${existente.gerada_em}; mantida sem remontar.`,
    );
    return { fila: existente, analisados: 0, custoUsd: 0, pendentesNaFila: 0, jaExistia: true };
  }

  await verificarNuncaAbordados(admin);

  const linhas = (await getLeadsParaExportar(admin)).filter(
    (l) => !l.lead.archived && !l.lead.is_group,
  );

  const em7 = hojeSP(new Date(agora.getTime() + 7 * 86_400_000));
  const { count: locacoes7d, error: erroLoc } = await admin
    .from("rentals")
    .select("id", { count: "exact", head: true })
    .gte("date", hoje)
    .lte("date", em7);
  if (erroLoc) throw new Error(`locações: ${erroLoc.message}`);

  const [{ saidas: saidasPorLead, despedidos }, semGente, gravadas] = await Promise.all([
    carregarSaidas(admin, linhas, agora),
    carregarSemGente(admin, linhas),
    carregarSaidasDaFila(admin, hoje),
  ]);
  const fila = montarFila(linhas, locacoes7d ?? 0, agora, {
    saidasPorLead,
    semGente,
    despedidos,
    ...gravadas,
  });

  // Análise dos pendentes que estão na fila, na ordem das seções.
  const porId = new Map(linhas.map((l) => [l.lead.id, l]));
  const pendentes = SECOES.flatMap((s) => fila.secoes[s] ?? [])
    .map((i) => porId.get(i.leadId))
    .filter((l) => l && (l.lead.needs_analysis || !l.analysis))
    .map((l) => l!.lead.id);

  let analisados = 0;
  let custoUsd = 0;
  let feitos = 0;
  if (pendentes.length > 0 && isAiConfigured()) {
    const equipment = await loadEquipment(admin);
    for (const leadId of pendentes) {
      if (Date.now() - inicio > LIMITE_ANALISE_MS) break;
      feitos += 1;
      try {
        const input = await loadAnalysisInput(admin, leadId, equipment);
        if (!input) continue;
        const r = await analyzeLead(admin, input);
        if (r.status === "analyzed") {
          analisados += 1;
          custoUsd += r.record.cost_usd;
        }
      } catch (e) {
        console.error(`[fila-do-dia] análise ${leadId}:`, e instanceof Error ? e.message : e);
      }
    }
  }

  // Todo item precisa ser um lead que existe agora no banco. Se algum não
  // for, nada é gravado: melhor sem fila do que fila com item fantasma.
  await exigirFilaValida(admin, fila.secoes, "montagem");

  // ignoreDuplicates: se outra montagem gravou a fila de hoje enquanto esta
  // rodava, a primeira vence e esta não sobrescreve (ON CONFLICT DO NOTHING).
  const { error } = await admin.from("fila_do_dia").upsert(
    {
      dia: fila.dia,
      gerada_em: fila.gerada_em,
      secoes: fila.secoes,
      locacoes_7d: fila.locacoes_7d,
      analisados,
      custo_usd: Math.round(custoUsd * 1_000_000) / 1_000_000,
      origem,
    },
    { onConflict: "dia", ignoreDuplicates: true },
  );
  if (error) {
    throw new Error(
      /fila_do_dia/.test(error.message)
        ? "Falta rodar a migração 0032 no Supabase."
        : error.message,
    );
  }

  // Relê o que ficou gravado e confere de novo: é isso que a tela vai mostrar.
  const gravada = await lerFilaGravada(admin, fila.dia);
  if (!gravada) throw new Error("A fila foi gravada mas não voltou na releitura.");
  await exigirFilaValida(admin, gravada.secoes, "releitura");
  const outraVenceu = gravada.gerada_em !== fila.gerada_em
    && new Date(gravada.gerada_em).getTime() !== new Date(fila.gerada_em).getTime();
  if (outraVenceu) {
    console.log(
      `[fila-do-dia] ${origem}: outra montagem gravou antes (${gravada.gerada_em}); a dela foi mantida.`,
    );
  }

  return {
    fila: outraVenceu ? gravada : fila,
    analisados,
    custoUsd,
    pendentesNaFila: pendentes.length - feitos,
    jaExistia: outraVenceu,
  };
}
