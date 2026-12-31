"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAiConfigured } from "@/lib/ai/anthropic";
import { analyzeLead } from "@/lib/ai/lead-analysis";
import { loadAnalysisInput, loadEquipment } from "@/lib/ai/load-input";
import { isDraftModel } from "@/lib/ai/models";
import { toInstagramHandle } from "@/lib/leads/instagram";
import { toLeadPhone } from "@/lib/leads/phone";
import { trocarTelefone } from "@/lib/leads/troca-telefone";
import { gerarFilaDoDia } from "@/lib/leads/fila-servidor";
import {
  hojeSP,
  MOTIVOS_MANUAIS,
  MOTIVOS_SAIDA,
  SECOES,
  TIPOS_LIMITE,
} from "./fila-do-dia";
import { getWhatsAppProvider } from "@/lib/whatsapp";
import {
  EFFECTIVE_TEMPERATURES,
  LEAD_STATUSES,
  type RecommendedAction,
} from "@/lib/leads/taxonomy";
import { resolverCidade } from "@/lib/geo/cidades";
import { TIPOS_RESPOSTA } from "./leads-types";
import { colunaExtraDoInstagram } from "./leads-shared";

export type ActionResult = { ok: boolean; error?: string };

async function requireSupabase() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  return supabase;
}

function revalidateLead(id: string) {
  revalidatePath("/derma-lux/leads");
  revalidatePath(`/derma-lux/leads/${id}`);
}

const idSchema = z.string().uuid("ID inválido");

// ============================================================================
//  Análise
// ============================================================================

/**
 * Reanalisa um lead.
 *
 * `force` ignora o cache por hash — é o que o botão "Reanalisar" faz quando o
 * dono discorda da leitura. `gerarRascunho` força a redação mesmo num lead
 * frio, que é o botão "Gerar mensagem".
 */
export type ReanalyzeResult = ActionResult & {
  /** A IA escreveu mensagem, ou recusou? A tela precisa saber para dar retorno. */
  gerouRascunho?: boolean;
  /** O texto escrito, para a tela abrir o WhatsApp sem esperar o refresh. */
  rascunho?: string | null;
  acao?: RecommendedAction | null;
};

const notasSchema = z
  .string()
  .trim()
  .max(2000, "Instruções muito longas (máx. 2000 caracteres).")
  .nullable();

export async function reanalyzeLead(
  id: string,
  opts: {
    force?: boolean;
    gerarRascunho?: boolean;
    /** Quem escreve a mensagem NESTA chamada. Nulo = o padrão. */
    draftModel?: string;
    /** "Gerar mensagem assim mesmo": a IA tem que devolver texto. */
    exigirMensagem?: boolean;
    /**
     * Instruções do dono para a IA, gravadas em `wa_leads.notes` antes de
     * analisar. Ausente = não mexe; string vazia = apaga.
     */
    notas?: string | null;
  } = {},
): Promise<ReanalyzeResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  if (!idSchema.safeParse(id).success) {
    return { ok: false, error: "ID inválido." };
  }

  if (!isAiConfigured()) {
    return {
      ok: false,
      error: "ANTHROPIC_API_KEY não configurada — a análise não pode rodar.",
    };
  }

  if (opts.notas !== undefined) {
    const notas = notasSchema.safeParse(opts.notas);
    if (!notas.success) {
      return { ok: false, error: notas.error.issues[0]?.message ?? "Instruções inválidas." };
    }
    // Pelo cliente do usuário: a allowlist da lux_staff vale aqui também.
    const { error } = await supabase
      .from("wa_leads")
      .update({ notes: notas.data || null })
      .eq("id", id);
    if (error) return { ok: false, error: error.message };
  }

  try {
    const admin = createAdminClient();
    const equipment = await loadEquipment(admin);
    const input = await loadAnalysisInput(admin, id, equipment);

    if (!input) return { ok: false, error: "Lead não encontrado." };

    // Validado contra a lista, e não repassado cru: este valor vem do
    // navegador e vira o `model` de uma chamada paga.
    const draftModel =
      opts.draftModel && isDraftModel(opts.draftModel)
        ? opts.draftModel
        : undefined;

    const resultado = await analyzeLead(admin, input, {
      force: opts.force ?? true,
      forceDraft: opts.gerarRascunho ?? true,
      exigirMensagem: opts.exigirMensagem ?? false,
      draftModel,
    });

    revalidateLead(id);

    // Recusar a escrever é um desfecho legítimo — "aguardar" e "descartar"
    // devolvem draft_message nulo de propósito. Sem dizer isso à tela, o
    // clique termina em silêncio e parece que o botão não fez nada.
    if (resultado.status === "analyzed") {
      return {
        ok: true,
        gerouRascunho: Boolean(resultado.record.draft_message),
        rascunho: resultado.record.draft_message ?? null,
        acao: resultado.record.recommended_action,
      };
    }

    // Pulada = a IA respondeu mas nada foi gravado. Dizer "concluída" aqui foi
    // o que escondeu, por muito tempo, reanálises pagas e jogadas fora.
    if (resultado.status === "skipped") {
      return { ok: false, error: `A análise não foi gravada: ${resultado.reason}.` };
    }

    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Falha na análise.";
    console.error("[leads-actions] reanalyzeLead:", msg);
    return { ok: false, error: msg };
  }
}

// ============================================================================
//  Edição manual do lead
// ============================================================================

/**
 * Marca a situação à mão, ou devolve o lead para a derivação da agenda.
 *
 * `null` limpa o rótulo — e limpar NÃO significa "novo": significa "deduza do
 * fato". Quem alugou há pouco volta a ser cliente sozinho, sem ninguém manter
 * isso à mão em centenas de leads.
 */
const statusSchema = z.enum(LEAD_STATUSES).nullable();
const motivoSchema = z.string().trim().max(300, "Motivo muito longo (máx. 300 caracteres).");

export async function updateLeadStatus(
  id: string,
  status: string | null,
  motivo?: string,
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  if (!idSchema.safeParse(id).success) {
    return { ok: false, error: "ID inválido." };
  }

  const parsed = statusSchema.safeParse(status);
  if (!parsed.success) return { ok: false, error: "Situação inválida." };

  // Regra do dono: "Descartado" só com motivo. Vale o motivo que veio junto
  // ou um que já estava gravado (marcar de novo um lead já explicado).
  const mudanca: { status: typeof parsed.data; motivo_descarte?: string } = {
    status: parsed.data,
  };
  if (parsed.data === "descartado") {
    const m = motivoSchema.safeParse(motivo ?? "");
    if (!m.success) {
      return { ok: false, error: m.error.issues[0]?.message ?? "Motivo inválido." };
    }
    if (m.data) {
      mudanca.motivo_descarte = m.data;
    } else {
      const { data: atual } = await supabase
        .from("wa_leads")
        .select("motivo_descarte")
        .eq("id", id)
        .maybeSingle();
      if (!atual?.motivo_descarte?.trim()) {
        return { ok: false, error: "Descartado precisa de um motivo." };
      }
    }
  }

  const { error } = await supabase
    .from("wa_leads")
    .update(mudanca)
    .eq("id", id);

  if (error) {
    return {
      ok: false,
      error: /motivo_descarte/.test(error.message)
        ? "Falta rodar a migração 0035 no Supabase."
        : error.message,
    };
  }

  revalidateLead(id);
  return { ok: true };
}

/**
 * Motivo do descarte (0035). Troca o motivo de um lead já descartado, ou
 * apaga (vazio) o de um que não está mais descartado. Não muda a situação:
 * marcar "Descartado" passa por `updateLeadStatus`, que exige o motivo.
 */

export async function salvarMotivoDescarte(
  id: string,
  motivo: string,
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };
  if (!idSchema.safeParse(id).success) return { ok: false, error: "ID inválido." };

  const parsed = motivoSchema.safeParse(motivo);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Motivo inválido." };
  }

  // Apagar o motivo de um lead descartado deixaria um descarte sem porquê.
  if (!parsed.data) {
    const { data: atual } = await supabase
      .from("wa_leads")
      .select("status")
      .eq("id", id)
      .maybeSingle();
    if (atual?.status === "descartado") {
      return {
        ok: false,
        error: "Descartado precisa de um motivo. Para apagar, tire antes o Descartado.",
      };
    }
  }

  const { error } = await supabase
    .from("wa_leads")
    .update({ motivo_descarte: parsed.data || null })
    .eq("id", id);
  if (error) {
    return {
      ok: false,
      error: /motivo_descarte/.test(error.message)
        ? "Falta rodar a migração 0035 no Supabase."
        : error.message,
    };
  }

  revalidateLead(id);
  return { ok: true };
}

/**
 * "Número errado" (0035): o telefone é de outra pessoa. Marcado, o lead conta
 * como sem WhatsApp (`temWhatsApp`), e a fila passa a sugerir o Instagram.
 * `false` desfaz, para quando a marcação foi engano.
 */
export async function marcarNumeroErrado(
  id: string,
  errado: boolean,
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };
  if (!idSchema.safeParse(id).success) return { ok: false, error: "ID inválido." };

  const { error } = await supabase
    .from("wa_leads")
    .update({ numero_errado_em: errado ? new Date().toISOString() : null })
    .eq("id", id);
  if (error) {
    return {
      ok: false,
      error: /numero_errado_em/.test(error.message)
        ? "Falta rodar a migração 0035 no Supabase."
        : error.message,
    };
  }

  revalidateLead(id);
  return { ok: true };
}

/**
 * Marca a temperatura à mão, ou devolve o lead para a leitura da IA.
 *
 * `null` limpa a marcação — a tela volta a exibir o que o modelo concluiu.
 *
 * NÃO toca em wa_lead_analyses: aquilo é o registro versionado do que a IA
 * disse, e sobrescrever falsificaria o histórico além de sumir na próxima
 * reanálise. A opinião do dono mora no lead, ao lado.
 *
 * Também não marca needs_analysis: discordar da temperatura não torna a
 * análise obsoleta — o resumo, as objeções e o rascunho seguem valendo.
 */
const temperaturaSchema = z.enum(EFFECTIVE_TEMPERATURES).nullable();

export async function updateLeadTemperature(
  id: string,
  temperatura: string | null,
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  if (!idSchema.safeParse(id).success) {
    return { ok: false, error: "ID inválido." };
  }

  const parsed = temperaturaSchema.safeParse(temperatura);
  if (!parsed.success) {
    return { ok: false, error: "Temperatura inválida." };
  }

  const { error } = await supabase
    .from("wa_leads")
    .update({ temperature_manual: parsed.data })
    .eq("id", id);

  if (error) return { ok: false, error: error.message };

  revalidateLead(id);
  return { ok: true };
}

/**
 * Marca (ou desmarca) que a mensagem saiu pelo direct do Instagram.
 *
 * É a única saída que o sistema não consegue enxergar sozinho: o que sai pelo
 * WhatsApp volta na sincronização e atualiza `last_outbound_at`; o Instagram
 * não volta nunca. Sem esta marcação, um lead que já recebeu mensagem fica
 * idêntico a um que nunca recebeu.
 *
 * Desmarcar apaga a data em vez de guardar um histórico: isto é o desfazer de
 * um toque errado, não um registro de auditoria.
 *
 * Marca `needs_analysis` porque muda o quadro que a IA lê — "mandei e não
 * respondeu" pede coisa diferente de "nunca falei com essa pessoa".
 *
 * Marcar também põe o lead como frio confirmado, a pedido do dono: a
 * abordagem pelo direct já foi feita, e o lead sai de "Devo responder". Por
 * cima de qualquer temperatura manual anterior, inclusive quente confirmado.
 * Desmarcar NÃO volta a temperatura: não há como saber o que havia antes, e
 * apagar a marcação poderia desfazer uma escolha que o dono fez à mão.
 */
export async function marcarInstagramEnviado(
  id: string,
  enviado: boolean,
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  if (!idSchema.safeParse(id).success) {
    return { ok: false, error: "ID inválido." };
  }

  const { error } = await supabase
    .from("wa_leads")
    .update({
      instagram_sent_at: enviado ? new Date().toISOString() : null,
      needs_analysis: true,
      ...(enviado ? { temperature_manual: "frio_confirmado" as const } : {}),
    })
    .eq("id", id);

  if (error) return { ok: false, error: error.message };

  revalidateLead(id);
  return { ok: true };
}

/**
 * "Instagram não encontrado": nem o dono nem a IA acharam o perfil.
 *
 * Tira o lead de "Sem Instagram" e da fila da busca em lote, e o põe no chip
 * "Instagram não encontrado". Não mexe em `needs_analysis`: a IA não lê esta
 * marca. A busca com IA também marca sozinha quando volta vazia; salvar um @
 * (`definirInstagram`) limpa a marca.
 */
export async function marcarInstagramNaoEncontrado(
  id: string,
  naoEncontrado: boolean,
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  if (!idSchema.safeParse(id).success) {
    return { ok: false, error: "ID inválido." };
  }

  const { error } = await supabase
    .from("wa_leads")
    .update({
      instagram_nao_encontrado_em: naoEncontrado ? new Date().toISOString() : null,
    })
    .eq("id", id);

  if (error) {
    return {
      ok: false,
      error: /instagram_nao_encontrado_em/.test(error.message)
        ? "Falta rodar a migração 0026_instagram_nao_encontrado.sql no Supabase."
        : error.message,
    };
  }

  revalidateLead(id);
  return { ok: true };
}

/**
 * Marca à mão o tipo de resposta do lead (0029), por cima da regra dos chips
 * "Resposta automática" e "Nunca respondeu". `null` volta a seguir a regra.
 * Não mexe em `needs_analysis`: a IA não lê esta marca.
 */
const tipoRespostaSchema = z.enum(TIPOS_RESPOSTA).nullable();

export async function marcarTipoResposta(
  id: string,
  valor: string | null,
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  if (!idSchema.safeParse(id).success) {
    return { ok: false, error: "ID inválido." };
  }

  const parsed = tipoRespostaSchema.safeParse(valor);
  if (!parsed.success) return { ok: false, error: "Tipo de resposta inválido." };

  const { error } = await supabase
    .from("wa_leads")
    .update({ resposta_manual: parsed.data })
    .eq("id", id);

  if (error) {
    return {
      ok: false,
      error: /resposta_manual/.test(error.message)
        ? "Falta rodar a migração 0029_resposta_manual.sql no Supabase."
        : error.message,
    };
  }

  revalidateLead(id);
  return { ok: true };
}

/**
 * Grava o Instagram do lead — hoje, o perfil que o dono escolheu entre os
 * candidatos da busca com IA.
 *
 * Passa pelo mesmo `toInstagramHandle` da importação, para a coluna guardar
 * sempre só o handle. Marca `instagram_escolhido_em`: a partir daí uma
 * planilha com outro @ não troca este (decisão do dono). O Instagram entra no contexto da IA, então a análise
 * vigente fica desatualizada.
 */
export async function definirInstagram(
  id: string,
  valor: string,
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  if (!idSchema.safeParse(id).success) {
    return { ok: false, error: "ID inválido." };
  }

  const handle = toInstagramHandle(valor);
  if (!handle) return { ok: false, error: "Esse @ não parece um perfil do Instagram." };

  // A marca faz a importação de planilha não trocar este @ depois.
  let { error } = await supabase
    .from("wa_leads")
    .update({
      instagram: handle,
      instagram_escolhido_em: new Date().toISOString(),
      needs_analysis: true,
    })
    .eq("id", id);

  // Sem a migração 0019 a coluna não existe. Salvar o @ vale mais que a
  // marca: grava sem ela (a planilha ainda poderá trocá-lo, como antes).
  if (error && /instagram_escolhido_em/.test(error.message)) {
    ({ error } = await supabase
      .from("wa_leads")
      .update({ instagram: handle, needs_analysis: true })
      .eq("id", id));
  }

  if (error) return { ok: false, error: error.message };

  // Achou: sai de "Instagram não encontrado". O @ já venceria a marca na
  // tela; limpar é para o dado não mentir. Sem a 0026 a coluna não existe, e
  // o erro não importa.
  await supabase
    .from("wa_leads")
    .update({ instagram_nao_encontrado_em: null })
    .eq("id", id)
    .not("instagram_nao_encontrado_em", "is", null);

  revalidateLead(id);
  return { ok: true };
}

/**
 * Tira o @ errado do lead, sem pôr outro no lugar. O espelho de "Número
 * errado": o Instagram some, o WhatsApp continua valendo, e a fila para de
 * sugerir o direct.
 *
 * Marca `instagram_escolhido_em`, para a importação de planilha não devolver
 * o mesmo @ (com a coluna vazia ela mantém o que está gravado, e com a marca
 * ela não troca), e "Instagram não encontrado", para o lead aparecer como
 * sem perfil. Um @ que vinha só de uma coluna extra da planilha sai dela
 * também. O histórico de envios pelo Instagram fica como está.
 */
export async function removerInstagram(id: string): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };
  if (!idSchema.safeParse(id).success) return { ok: false, error: "ID inválido." };

  const { data: lead, error: erroLeitura } = await supabase
    .from("wa_leads")
    .select("extra")
    .eq("id", id)
    .maybeSingle();
  if (erroLeitura) return { ok: false, error: erroLeitura.message };
  if (!lead) return { ok: false, error: "Lead não encontrado." };

  const agora = new Date().toISOString();
  const mudanca: Record<string, unknown> = {
    instagram: null,
    instagram_escolhido_em: agora,
    instagram_nao_encontrado_em: agora,
    needs_analysis: true,
  };
  const daExtra = colunaExtraDoInstagram(lead.extra);
  if (daExtra && lead.extra && typeof lead.extra === "object") {
    const extra = { ...(lead.extra as Record<string, unknown>) };
    delete extra[daExtra[0]];
    mudanca.extra = extra;
  }

  const { error } = await supabase.from("wa_leads").update(mudanca).eq("id", id);
  if (error) {
    return {
      ok: false,
      error: /instagram_(escolhido|nao_encontrado)_em/.test(error.message)
        ? "Falta rodar as migrações 0019 e 0026 no Supabase."
        : error.message,
    };
  }

  revalidateLead(id);
  return { ok: true };
}

/**
 * Grava as instruções do dono para a IA sem analisar — salvar não pode custar
 * uma chamada paga. Marca o lead como pendente, porque a análise vigente foi
 * feita sem elas.
 */
export async function updateLeadNotes(
  id: string,
  notas: string | null,
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  if (!idSchema.safeParse(id).success) {
    return { ok: false, error: "ID inválido." };
  }

  const parsed = notasSchema.safeParse(notas);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Instruções inválidas." };
  }

  const { error } = await supabase
    .from("wa_leads")
    .update({ notes: parsed.data || null, needs_analysis: true })
    .eq("id", id);

  if (error) return { ok: false, error: error.message };

  revalidateLead(id);
  return { ok: true };
}

const detailsSchema = z.object({
  clinic_name: z.string().trim().max(200).nullish(),
  specialty: z.string().trim().max(120).nullish(),
  city: z.string().trim().max(120).nullish(),
  notes: z.string().trim().max(5000).nullish(),
});

export async function updateLeadDetails(
  id: string,
  input: unknown,
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  if (!idSchema.safeParse(id).success) {
    return { ok: false, error: "ID inválido." };
  }

  const parsed = detailsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }

  const { error } = await supabase
    .from("wa_leads")
    .update({
      clinic_name: parsed.data.clinic_name || null,
      specialty: parsed.data.specialty || null,
      city: parsed.data.city || null,
      notes: parsed.data.notes || null,
      // Esses campos entram no contexto da IA, então a análise vigente ficou
      // desatualizada no momento em que eles mudaram.
      needs_analysis: true,
    })
    .eq("id", id);

  if (error) return { ok: false, error: error.message };

  revalidateLead(id);
  return { ok: true };
}

/**
 * "Trocar telefone" na ficha: o mesmo lead passa a usar outro número, e o
 * velho fica em `telefones_anteriores` (0031). Ver `trocarTelefone()`.
 *
 * Número que já é de outro lead é recusado com o nome e o id dele, para a
 * tela oferecer o link — juntar dois leads é decisão do dono.
 */
export type TrocaTelefoneResult = ActionResult & {
  outro?: { id: string; nome: string };
};

export async function trocarTelefoneLead(
  id: string,
  numero: string,
): Promise<TrocaTelefoneResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  if (!idSchema.safeParse(id).success) {
    return { ok: false, error: "ID inválido." };
  }

  const novo = toLeadPhone(z.string().trim().max(40).catch("").parse(numero));
  if (!novo) {
    return { ok: false, error: "Número inválido. Use DDD + número, ex: (18) 99999-8888." };
  }

  const { data: lead, error: erroLead } = await supabase
    .from("wa_leads")
    .select("id, phone_key, telefones_anteriores")
    .eq("id", id)
    .maybeSingle();
  if (erroLead) {
    return {
      ok: false,
      error: /telefones_anteriores/.test(erroLead.message)
        ? "Falta rodar a migração 0031 no Supabase."
        : erroLead.message,
    };
  }
  if (!lead) return { ok: false, error: "Lead não encontrado." };

  const r = await trocarTelefone(supabase, lead, novo);
  if (!r.ok) {
    if (r.motivo === "mesmo_numero") {
      return { ok: false, error: "Esse já é o número do lead." };
    }
    if (r.motivo === "numero_de_outro_lead") {
      return {
        ok: false,
        error: `Esse número já é de outro lead: ${r.outro.nome}.`,
        outro: r.outro,
      };
    }
    return { ok: false, error: r.mensagem };
  }

  revalidateLead(id);
  return { ok: true };
}

// ============================================================================
//  Juntar dois leads que são a mesma pessoa (0033)
// ============================================================================

export type LeadParaJuntar = {
  id: string;
  nome: string;
  telefone: string;
  mensagens: number;
  locacoes: number;
};

/**
 * Acha, pelo telefone, o lead com quem juntar este. Só consulta: a tela mostra
 * quem é antes de o dono confirmar.
 */
export async function acharLeadParaJuntar(
  id: string,
  numero: string,
): Promise<ActionResult & { lead?: LeadParaJuntar }> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };
  if (!idSchema.safeParse(id).success) return { ok: false, error: "ID inválido." };

  const tel = toLeadPhone(z.string().trim().max(40).catch("").parse(numero));
  if (!tel) {
    return { ok: false, error: "Número inválido. Use DDD + número, ex: (18) 99999-8888." };
  }

  const { data, error } = await supabase
    .from("wa_leads")
    .select("id, phone_e164, display_name, sheet_name, clinic_name, is_group")
    .or(`phone_key.eq.${tel.phoneKey},telefones_anteriores.cs.{${tel.phoneKey}}`)
    .limit(1);
  if (error) return { ok: false, error: error.message };
  const outro = data?.[0];
  if (!outro) return { ok: false, error: "Nenhum lead com esse número." };
  if (outro.id === id) return { ok: false, error: "Esse número é deste lead." };
  if (outro.is_group) return { ok: false, error: "Esse número é de um grupo." };

  const [msgs, locs] = await Promise.all([
    supabase.from("wa_messages").select("id", { count: "exact", head: true }).eq("lead_id", outro.id),
    supabase.from("rentals").select("id", { count: "exact", head: true }).eq("wa_lead_id", outro.id),
  ]);

  return {
    ok: true,
    lead: {
      id: outro.id,
      nome:
        outro.display_name || outro.sheet_name || outro.clinic_name || outro.phone_e164,
      telefone: outro.phone_e164,
      mensagens: msgs.count ?? 0,
      locacoes: locs.count ?? 0,
    },
  };
}

/**
 * Passa este lead (origem) para dentro de outro (destino) e apaga a origem.
 * O trabalho todo é a função `juntar_leads` do banco, numa transação só.
 */
export async function juntarLeads(
  origemId: string,
  destinoId: string,
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };
  if (!idSchema.safeParse(origemId).success || !idSchema.safeParse(destinoId).success) {
    return { ok: false, error: "ID inválido." };
  }

  const { error } = await supabase.rpc("juntar_leads", {
    p_origem: origemId,
    p_destino: destinoId,
  });
  if (error) {
    const msg = error.message;
    if (/juntar_leads/.test(msg) && /function|schema cache/i.test(msg)) {
      return { ok: false, error: "Falta rodar a migração 0033 no Supabase." };
    }
    if (msg.includes("sem_permissao")) return { ok: false, error: "Sem permissão." };
    if (msg.includes("lead_nao_encontrado")) return { ok: false, error: "Lead não encontrado." };
    if (msg.includes("mesmo_lead")) return { ok: false, error: "É o mesmo lead." };
    if (msg.includes("grupo")) return { ok: false, error: "Grupo não pode ser juntado." };
    console.error("[juntar-leads]", msg);
    return { ok: false, error: msg };
  }

  revalidatePath("/derma-lux/leads");
  revalidatePath(`/derma-lux/leads/${destinoId}`);
  return { ok: true };
}

export async function archiveLead(id: string): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  if (!idSchema.safeParse(id).success) {
    return { ok: false, error: "ID inválido." };
  }

  const { error } = await supabase
    .from("wa_leads")
    .update({ archived: true })
    .eq("id", id);

  if (error) return { ok: false, error: error.message };

  revalidatePath("/derma-lux/leads");
  return { ok: true };
}

/**
 * Registra que o rascunho foi copiado.
 *
 * Serve de trilha do que efetivamente virou mensagem — e é o gancho por onde
 * o envio pelo painel entra na v2, trocando channel para 'api'.
 */
export async function registerDraftCopied(
  leadId: string,
  analysisId: string,
  body: string,
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  if (!idSchema.safeParse(leadId).success || !idSchema.safeParse(analysisId).success) {
    return { ok: false, error: "ID inválido." };
  }
  if (!body.trim()) return { ok: false, error: "Mensagem vazia." };

  const { error } = await supabase.from("wa_outbound").insert({
    lead_id: leadId,
    analysis_id: analysisId,
    body: body.slice(0, 5000),
    channel: "manual",
    status: "copiado",
  });

  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

// ============================================================================
//  Tem WhatsApp?
// ============================================================================

/**
 * Por clique do "Verificar números". Baixo de propósito: consultar muito número
 * desconhecido de uma vez é padrão de spam para o WhatsApp — ver LEADS.md,
 * "Risco de banimento".
 */
const LOTE_VERIFICACAO = 25;

export type VerificacaoResult = ActionResult & {
  verificados?: number;
  comWhatsApp?: number;
  semWhatsApp?: number;
  /** Números ainda sem verificação, depois deste lote. */
  restantes?: number;
  /** Só no modo de um lead: a resposta para ele. */
  existe?: boolean;
};

const verificacaoSchema = z.object({
  id: z.string().uuid("ID inválido").optional(),
  /**
   * A consulta automática da ficha não invalida o radar. Uma revalidação numa
   * Server Action faz o Next jogar fora a lista que estava guardada na
   * memória, e o "← Voltar ao radar" deixava de ser instantâneo: remontava os
   * ~1000 leads no servidor, com a página pulando de lugar no meio do caminho.
   * A ficha mostra a resposta sozinha (`existe`), e o radar a lê na próxima
   * carga.
   */
  silenciosa: z.boolean().optional(),
});

function erroDeVerificacao(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("whatsapp_existe") || msg.includes("whatsapp_verificado_em")) {
    return "Falta rodar a migração 0020_whatsapp_verificado.sql no Supabase.";
  }
  return msg;
}

/**
 * Pergunta ao WhatsApp se o telefone tem conta e grava a resposta.
 *
 * Com `id`: verifica aquele lead, mesmo que já verificado (é o "Verificar de
 * novo" da ficha). Sem `id`: o próximo lote de números nunca verificados e sem
 * conversa — conversa sincronizada já prova que a conta existe. Fixo E
 * celular: começou só com fixo, mas celular sem WhatsApp também aparece (número
 * antigo, de recepção, desativado) e enchia o filtro "Não mandei no WhatsApp".
 * Descartado não entra: não vale gastar consulta com quem foi posto de lado.
 *
 * Número que o provedor não respondeu fica como estava: gravar "não tem" por
 * falta de resposta esconderia o botão do WhatsApp de quem tem.
 */
export async function verificarWhatsApp(
  input: { id?: string; silenciosa?: boolean } = {},
): Promise<VerificacaoResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  const parsed = verificacaoSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message };
  }
  const { id, silenciosa } = parsed.data;

  const provider = getWhatsAppProvider();
  if (!provider.checkNumbers) {
    return { ok: false, error: "O provedor de WhatsApp não sabe verificar números." };
  }

  const pendentes = () =>
    supabase
      .from("wa_leads")
      .select("id, phone_e164", { count: "exact" })
      .eq("archived", false)
      .eq("is_group", false)
      .is("whatsapp_verificado_em", null)
      .is("wa_jid", null)
      .is("last_inbound_at", null)
      .is("last_outbound_at", null)
      .or("status.is.null,status.neq.descartado");

  try {
    const { data, error } = id
      ? await supabase.from("wa_leads").select("id, phone_e164").eq("id", id)
      : await pendentes().order("created_at").limit(LOTE_VERIFICACAO);
    if (error) throw new Error(error.message);

    const leads = (data ?? []).filter((l) => l.phone_e164);
    if (id && leads.length === 0) return { ok: false, error: "Lead não encontrado." };

    const respostas =
      leads.length > 0
        ? await provider.checkNumbers([...new Set(leads.map((l) => l.phone_e164))])
        : {};

    const agora = new Date().toISOString();
    const porResposta = { true: [] as string[], false: [] as string[] };
    for (const l of leads) {
      const existe = respostas[l.phone_e164];
      if (typeof existe === "boolean") porResposta[`${existe}`].push(l.id);
    }

    for (const existe of [true, false] as const) {
      const ids = porResposta[`${existe}`];
      if (ids.length === 0) continue;
      const { error: erroUpdate } = await supabase
        .from("wa_leads")
        .update({ whatsapp_existe: existe, whatsapp_verificado_em: agora })
        .in("id", ids);
      if (erroUpdate) throw new Error(erroUpdate.message);
    }

    const verificados = porResposta.true.length + porResposta.false.length;
    if (id && verificados === 0) {
      return { ok: false, error: "O WhatsApp não respondeu sobre este número. Tente de novo." };
    }

    let restantes = 0;
    if (!id) {
      const { count } = await pendentes().limit(1);
      restantes = count ?? 0;
    }

    if (id && silenciosa) {
      // sem revalidação: ver o esquema
    } else if (id) revalidateLead(id);
    else revalidatePath("/derma-lux/leads");

    return {
      ok: true,
      verificados,
      comWhatsApp: porResposta.true.length,
      semWhatsApp: porResposta.false.length,
      restantes,
      existe: id ? porResposta.true.length > 0 : undefined,
    };
  } catch (err) {
    console.error("[verificar-whatsapp]", err);
    return { ok: false, error: erroDeVerificacao(err) };
  }
}

// ============================================================================
//  Fila do dia
// ============================================================================

/**
 * "Montar agora": para quando o cron das 6h não rodou (deploy novo, segredo
 * ausente) ou o dono abriu o Radar antes. Só monta se ainda não existe a fila
 * de hoje — remontar no meio do dia zeraria o progresso.
 */
export async function montarFilaDoDiaAgora(): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  // A service role ignora o RLS; quem não é da equipe não chega a ela.
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { data: staff } = await supabase
    .from("lux_staff")
    .select("user_id")
    .eq("user_id", user?.id ?? "")
    .maybeSingle();
  if (!staff) return { ok: false, error: "Sem permissão." };

  const { data: existe, error: erroLer } = await supabase
    .from("fila_do_dia")
    .select("dia")
    .eq("dia", hojeSP())
    .maybeSingle();
  if (erroLer) {
    return {
      ok: false,
      error: /fila_do_dia/.test(erroLer.message)
        ? "Falta rodar a migração 0032 no Supabase."
        : erroLer.message,
    };
  }
  if (existe) {
    revalidatePath("/derma-lux/leads");
    return { ok: true };
  }

  try {
    await gerarFilaDoDia(createAdminClient(), "manual");
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Falha ao montar a fila." };
  }
  revalidatePath("/derma-lux/leads");
  return { ok: true };
}

const saidaSchema = z.object({
  leadId: idSchema,
  secao: z.enum(SECOES),
  motivo: z.enum(MOTIVOS_SAIDA),
});

function erroDaSaida(message: string): string {
  return /fila_do_dia_saidas|contato_fora_em|instagram_seguido_em/.test(message)
    ? "Falta rodar a migração 0036 no Supabase."
    : message;
}

/**
 * Grava que itens saíram da fila de hoje, com o motivo que a tela deduziu
 * (mensagem enviada, respondido, tirado do jogo). Chamado pela própria Fila do
 * dia assim que percebe a saída: daí em diante o item fica feito, mesmo que o
 * lead mude de estado. A primeira saída vale; repetir não muda nada.
 */
export async function gravarSaidasDaFila(itens: unknown): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  const parsed = z.array(saidaSchema).max(200).safeParse(itens);
  if (!parsed.success) return { ok: false, error: "Itens inválidos." };
  if (parsed.data.length === 0) return { ok: true };

  const dia = hojeSP();
  const { error } = await supabase.from("fila_do_dia_saidas").upsert(
    parsed.data.map((i) => ({ dia, lead_id: i.leadId, secao: i.secao, motivo: i.motivo })),
    { onConflict: "dia,lead_id", ignoreDuplicates: true },
  );
  if (error) return { ok: false, error: erroDaSaida(error.message) };
  return { ok: true };
}

const tirarSchema = z.object({
  leadId: idSchema,
  secao: z.enum(SECOES),
  motivo: z.enum(MOTIVOS_MANUAIS),
});

/**
 * "Tirar da fila…" no item: o dono diz por que o lead sai hoje. Além de gravar
 * a saída, a escolha deixa a marca no lead, para valer fora da fila também:
 *
 *  - já chamei por fora: `contato_fora_em` (conta como mensagem nossa);
 *  - resposta automática: `resposta_manual` = automática;
 *  - número errado: `numero_errado_em` (sai do WhatsApp, o Instagram segue);
 *  - duplicado e sem canal: só a saída, que também tira o lead da prospecção
 *    nos próximos dias. Duplicado de verdade se resolve com "Juntar com outro
 *    lead" na ficha.
 */
export async function tirarDaFila(input: unknown): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  const parsed = tirarSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const { leadId, secao, motivo } = parsed.data;

  const agora = new Date().toISOString();
  const marca =
    motivo === "ja_chamei"
      ? { contato_fora_em: agora, needs_analysis: true }
      : motivo === "robo"
        ? { resposta_manual: "automatica" as const }
        : motivo === "numero_errado"
          ? { numero_errado_em: agora }
          : null;
  if (marca) {
    const { error } = await supabase.from("wa_leads").update(marca).eq("id", leadId);
    if (error) return { ok: false, error: erroDaSaida(error.message) };
  }

  // A escolha do dono vence uma saída deduzida antes (upsert sem ignorar).
  const { error } = await supabase
    .from("fila_do_dia_saidas")
    .upsert(
      { dia: hojeSP(), lead_id: leadId, secao, motivo, criado_em: agora },
      { onConflict: "dia,lead_id" },
    );
  if (error) return { ok: false, error: erroDaSaida(error.message) };

  revalidateLead(leadId);
  return { ok: true };
}

const desfazerSchema = z.object({ leadId: idSchema });

/**
 * Desfaz o "Tirar da fila…" de hoje (#203): apaga a saída gravada e tira a
 * marca que ela deixou no lead, só quando a marca é a daquela saída (mesmo
 * instante). Uma marca mais antiga, de outro dia, fica como está.
 */
export async function desfazerTiradaDaFila(input: unknown): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };

  const parsed = desfazerSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const { leadId } = parsed.data;
  const dia = hojeSP();

  const { data: saida, error: e1 } = await supabase
    .from("fila_do_dia_saidas")
    .select("motivo, criado_em")
    .eq("dia", dia)
    .eq("lead_id", leadId)
    .maybeSingle();
  if (e1) return { ok: false, error: erroDaSaida(e1.message) };
  if (!saida) return { ok: false, error: "Nada para desfazer hoje neste lead." };
  const { motivo, criado_em } = saida as { motivo: string; criado_em: string | null };
  if (!(MOTIVOS_MANUAIS as readonly string[]).includes(motivo)) {
    return { ok: false, error: "Esta saída veio de um envio ou resposta, não de um toque." };
  }

  const { data: lead, error: e2 } = await supabase
    .from("wa_leads")
    .select("contato_fora_em, numero_errado_em, resposta_manual")
    .eq("id", leadId)
    .maybeSingle();
  if (e2) return { ok: false, error: erroDaSaida(e2.message) };
  const l = (lead ?? {}) as {
    contato_fora_em: string | null;
    numero_errado_em: string | null;
    resposta_manual: string | null;
  };
  const mesmoInstante = (a: string | null) =>
    a != null && criado_em != null && new Date(a).getTime() === new Date(criado_em).getTime();

  const volta =
    motivo === "ja_chamei" && mesmoInstante(l.contato_fora_em)
      ? { contato_fora_em: null, needs_analysis: true }
      : motivo === "numero_errado" && mesmoInstante(l.numero_errado_em)
        ? { numero_errado_em: null }
        : motivo === "robo" && l.resposta_manual === "automatica"
          ? { resposta_manual: null }
          : null;
  if (volta) {
    const { error } = await supabase.from("wa_leads").update(volta).eq("id", leadId);
    if (error) return { ok: false, error: erroDaSaida(error.message) };
  }

  const { error } = await supabase
    .from("fila_do_dia_saidas")
    .delete()
    .eq("dia", dia)
    .eq("lead_id", leadId);
  if (error) return { ok: false, error: erroDaSaida(error.message) };

  revalidateLead(leadId);
  return { ok: true };
}

/**
 * "Já chamei por fora" na ficha: mensagem mandada por outro celular ou por
 * ligação, que o WhatsApp do Radar não vê. `false` desfaz um toque errado.
 * Marca `needs_analysis`: "já falei com ele" muda o que a IA sugere.
 */
export async function marcarContatoFora(id: string, feito: boolean): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };
  if (!idSchema.safeParse(id).success) return { ok: false, error: "ID inválido." };

  const { error } = await supabase
    .from("wa_leads")
    .update({ contato_fora_em: feito ? new Date().toISOString() : null, needs_analysis: true })
    .eq("id", id);
  if (error) return { ok: false, error: erroDaSaida(error.message) };

  revalidateLead(id);
  return { ok: true };
}

/**
 * "No momento não": data de retomada (`snoozed_until`). O lead fica na base,
 * sem virar descartado, e sai do pitch até a data; depois volta sozinho para
 * a Fila do dia. `null` desfaz. A data vem como AAAA-MM-DD, dia de São Paulo.
 */
export async function marcarRetomada(id: string, dia: string | null): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };
  if (!idSchema.safeParse(id).success) return { ok: false, error: "ID inválido." };

  let valor: string | null = null;
  if (dia !== null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return { ok: false, error: "Data inválida." };
    const quando = new Date(`${dia}T06:00:00-03:00`);
    if (Number.isNaN(quando.getTime()) || quando.getTime() <= Date.now()) {
      return { ok: false, error: "Escolha uma data a partir de amanhã." };
    }
    valor = quando.toISOString();
  }

  const { error } = await supabase
    .from("wa_leads")
    .update({ snoozed_until: valor })
    .eq("id", id);
  if (error) return { ok: false, error: erroDaSaida(error.message) };

  revalidateLead(id);
  return { ok: true };
}

/**
 * Próxima ação do lead (0041): o que fazer, quem faz e uma observação curta.
 * A data de retomada é `marcarRetomada`. Texto vazio limpa o campo.
 */
export async function salvarProximaAcao(
  id: string,
  dados: { proximaAcao: string; responsavel: string; obs: string },
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };
  if (!idSchema.safeParse(id).success) return { ok: false, error: "ID inválido." };

  const limpo = (v: unknown, max: number) =>
    typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

  const { error } = await supabase
    .from("wa_leads")
    .update({
      proxima_acao: limpo(dados?.proximaAcao, 200),
      responsavel: limpo(dados?.responsavel, 80),
      obs_curta: limpo(dados?.obs, 280),
    })
    .eq("id", id);
  if (error) {
    return {
      ok: false,
      error: /proxima_acao|responsavel|obs_curta/.test(error.message)
        ? "Falta rodar a migração 0041 no Supabase."
        : error.message,
    };
  }

  revalidateLead(id);
  return { ok: true };
}

/**
 * "Segui no Instagram": conta no limite diário de follows da Fila do dia.
 * `false` desfaz um toque errado. Não mexe na temperatura nem na fila: seguir
 * não é abordar.
 */
export async function marcarSeguidoInstagram(id: string, seguido: boolean): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };
  if (!idSchema.safeParse(id).success) return { ok: false, error: "ID inválido." };

  const { error } = await supabase
    .from("wa_leads")
    .update({ instagram_seguido_em: seguido ? new Date().toISOString() : null })
    .eq("id", id);
  if (error) return { ok: false, error: erroDaSaida(error.message) };

  revalidateLead(id);
  return { ok: true };
}

/**
 * "DM bloqueada": a conta do lead não aceita direct (#212). Tira o lead do
 * primeiro contato e da cadência pelo Instagram; `false` desfaz. Não mexe na
 * temperatura: a conta fechada não diz nada sobre o interesse.
 */
export async function marcarDmInstagramBloqueada(
  id: string,
  bloqueada: boolean,
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };
  if (!idSchema.safeParse(id).success) return { ok: false, error: "ID inválido." };

  const { error } = await supabase
    .from("wa_leads")
    .update({ instagram_dm_bloqueada_em: bloqueada ? new Date().toISOString() : null })
    .eq("id", id);
  if (error) {
    return {
      ok: false,
      error: /instagram_dm_bloqueada_em/.test(error.message)
        ? "Falta rodar a migração 0045 no Supabase."
        : error.message,
    };
  }

  revalidateLead(id);
  return { ok: true };
}

/**
 * Directs, follows e contatos novos de WhatsApp feitos fora do app (0037):
 * `+1` grava uma unidade no dia de hoje; `-1` apaga a mais recente do mesmo
 * tipo, hoje. Não mexe em lead nenhum: é só a conta dos limites do dia.
 */
export async function registrarForaDoApp(tipo: string, delta: 1 | -1): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };
  if (!(TIPOS_LIMITE as readonly string[]).includes(tipo)) return { ok: false, error: "Tipo inválido." };
  if (delta !== 1 && delta !== -1) return { ok: false, error: "Valor inválido." };

  const dia = hojeSP();
  const semMigracao = (m: string) =>
    /limites_dia_registros/.test(m) ? "Falta rodar a migração 0037 no Supabase." : m;

  if (delta === 1) {
    const { error } = await supabase.from("limites_dia_registros").insert({ dia, tipo });
    if (error) return { ok: false, error: semMigracao(error.message) };
  } else {
    const { data, error } = await supabase
      .from("limites_dia_registros")
      .select("id")
      .eq("dia", dia)
      .eq("tipo", tipo)
      .order("criado_em", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) return { ok: false, error: semMigracao(error.message) };
    if (!data) return { ok: false, error: "Não há registro feito fora do app para desfazer hoje." };
    const { error: e } = await supabase.from("limites_dia_registros").delete().eq("id", data.id);
    if (e) return { ok: false, error: e.message };
  }

  revalidatePath("/derma-lux/leads");
  return { ok: true };
}

// ============================================================================
//  Cidade e especialidade na ficha
// ============================================================================

const cidadeEspecialidadeSchema = z.object({
  specialty: z.string().trim().max(120, "Especialidade muito longa (máx. 120)."),
  city: z.string().trim().max(120, "Cidade muito longa (máx. 120)."),
  uf: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^([A-Z]{2})?$/, "UF com 2 letras, como SP."),
});

export type CidadeEspecialidadeResult = ActionResult & {
  /** A cidade bate com um município conhecido (é o que as Janelas usam). */
  cidadeReconhecida?: boolean;
};

/**
 * Corrige especialidade, cidade e UF direto no cabeçalho da ficha. Antes o
 * cabeçalho era só leitura, e escrever a cidade nas instruções da IA não
 * preenchia o campo: a fila, as Janelas da rota e o filtro por cidade seguiam
 * sem ela. Os campos entram no contexto da IA, então a análise fica marcada
 * como desatualizada (a tela reanalisa em seguida).
 */
export async function salvarCidadeEspecialidade(
  id: string,
  input: unknown,
): Promise<CidadeEspecialidadeResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };
  if (!idSchema.safeParse(id).success) return { ok: false, error: "ID inválido." };

  const parsed = cidadeEspecialidadeSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }
  const { specialty, city, uf } = parsed.data;

  const { error } = await supabase
    .from("wa_leads")
    .update({
      specialty: specialty || null,
      city: city || null,
      uf: uf || null,
      needs_analysis: true,
    })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };

  revalidateLead(id);
  return { ok: true, cidadeReconhecida: city ? resolverCidade(city, uf || null) !== null : undefined };
}

/**
 * Validação de um celular ou Instagram de média confiança (0040).
 *
 * Aprovar libera o dado para a Fila do dia. Rejeitar tira o canal sem apagar
 * nada: o celular vira "número errado" (o Instagram continua valendo), e o
 * @ sai do campo e fica guardado em `extra` ("Instagram rejeitado"), para
 * dar para desfazer. `null` desfaz a decisão e devolve o que foi tirado.
 */
export async function validarDado(
  id: string,
  campo: "celular" | "instagram",
  decisao: "aprovado" | "rejeitado" | null,
): Promise<ActionResult> {
  const supabase = await requireSupabase();
  if (!supabase) return { ok: false, error: "Sessão expirada. Entre novamente." };
  if (!idSchema.safeParse(id).success) return { ok: false, error: "ID inválido." };
  if (campo !== "celular" && campo !== "instagram") return { ok: false, error: "Campo inválido." };
  if (decisao !== null && decisao !== "aprovado" && decisao !== "rejeitado") {
    return { ok: false, error: "Decisão inválida." };
  }

  const { data: atual, error: erroLer } = await supabase
    .from("wa_leads")
    .select("instagram, extra, validacao_celular, validacao_instagram")
    .eq("id", id)
    .maybeSingle();
  if (erroLer || !atual) {
    return {
      ok: false,
      error: /validacao_/.test(erroLer?.message ?? "")
        ? "Falta rodar a migração 0040 no Supabase."
        : (erroLer?.message ?? "Lead não encontrado."),
    };
  }

  const agora = new Date().toISOString();
  const mudanca: Record<string, unknown> = { validado_em: decisao ? agora : null };

  if (campo === "celular") {
    mudanca.validacao_celular = decisao;
    // Rejeitar o celular é o "número errado" de sempre: sai do WhatsApp e
    // mantém o Instagram. Desfazer a rejeição devolve o número.
    if (decisao === "rejeitado") mudanca.numero_errado_em = agora;
    else if (atual.validacao_celular === "rejeitado") mudanca.numero_errado_em = null;
  } else {
    mudanca.validacao_instagram = decisao;
    const extra = { ...((atual.extra as Record<string, unknown> | null) ?? {}) };
    if (decisao === "rejeitado" && atual.instagram) {
      extra["Instagram rejeitado"] = atual.instagram;
      mudanca.instagram = null;
      mudanca.extra = extra;
    } else if (decisao !== "rejeitado" && atual.validacao_instagram === "rejeitado") {
      const guardado = extra["Instagram rejeitado"];
      if (typeof guardado === "string" && guardado) mudanca.instagram = guardado;
      delete extra["Instagram rejeitado"];
      mudanca.extra = extra;
    }
  }

  const { error } = await supabase.from("wa_leads").update(mudanca).eq("id", id);
  if (error) {
    return {
      ok: false,
      error: /validacao_|validado_em/.test(error.message)
        ? "Falta rodar a migração 0040 no Supabase."
        : error.message,
    };
  }

  revalidateLead(id);
  revalidatePath("/derma-lux/leads/qualidade");
  return { ok: true };
}
