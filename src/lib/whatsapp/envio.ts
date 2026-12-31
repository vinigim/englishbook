import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { waPhoneKey } from "@/lib/leads/phone";
import { hojeSP, LIMITE_WHATSAPP_NOVOS } from "@/app/derma-lux/fila-do-dia";
import { getWhatsAppProvider } from "./index";
import { aplicarTiquesGuardados, ingestMessages } from "./ingest";
import { inicioDoDiaSP, leadsNovosWhatsAppHoje } from "./novos-hoje";
import { ErroDeEnvio, type NormalizedMessage } from "./provider";
import {
  JANELA_DUPLICADO_MS,
  statusDoEnvioAvanca,
  type EnvioRegistro,
  type OrigemEnvio,
  type StatusDoEnvio,
  type TipoEnvio,
} from "./envio-tipos";

/**
 * Envio de WhatsApp pelo servidor, pela Evolution.
 *
 * TODA mensagem que o Radar manda passa por `enviarWhatsApp()`. É aqui, e só
 * aqui, que ficam as travas:
 *
 *  1. Liberação: até o dono liberar (wa_envio_config.liberado), só os
 *     números de teste recebem.
 *  2. Anti-duplicado: o mesmo texto para o mesmo número no mesmo dia tem a
 *     mesma chave (unique no banco). Duplo clique, nova tentativa da Muse ou
 *     página recarregada caem na chave e recebem o registro original. Além
 *     do dia, o mesmo texto nas últimas 24 h também conta como repetido.
 *  3. Pendente: um envio sem confirmação (a Evolution não respondeu, ou
 *     respondeu e o WhatsApp não deu nem um tique) bloqueia o MESMO texto
 *     para o mesmo número até alguém conferir a conversa e liberar, ou o
 *     tique chegar.
 *  4. Limite do dia: primeiro contato só até LIMITE_WHATSAPP_NOVOS por dia,
 *     contando também os feitos fora do app. Resposta em conversa existente
 *     não conta.
 *
 * A chave da Evolution fica no servidor (provider). Os registros e o log
 * guardam lead, horário e motivo; o texto fica só no próprio envio.
 */

export type PedidoDeEnvio = {
  /** O lead. Sem lead, só vale para número de teste. */
  leadId: string | null;
  /** Só para envio de teste sem lead: o número, com DDI. */
  telefone?: string | null;
  texto: string;
  origem: OrigemEnvio;
  userId: string | null;
};

export type ResultadoDoEnvio =
  | { resultado: "enviado"; envio: EnvioRegistro }
  | { resultado: "ja_enviado"; envio: EnvioRegistro }
  | { resultado: "pendente_bloqueado"; envio: EnvioRegistro }
  | { resultado: "limite"; usados: number; limite: number }
  | { resultado: "bloqueado"; motivo: string }
  /** A Evolution recusou ou não confirmou. `envio` traz o status final. */
  | { resultado: "erro"; envio: EnvioRegistro | null; mensagem: string };

const COLUNAS =
  "id, chave, lead_id, telefone, texto, tipo, origem, status, status_evolution, provider_message_id, erro, criado_em, enviado_em, status_em, liberado_em, liberado_motivo";

const MAX_TEXTO = 4000;

/** Texto comparável: espaços e quebras não fazem dois envios diferentes. */
export function normalizarTexto(texto: string): string {
  return texto.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

export function hashDoTexto(texto: string): string {
  return createHash("sha256").update(normalizarTexto(texto)).digest("hex");
}

/**
 * A chave única do envio: lead + conversa (número, sem o 9º dígito) + texto
 * + dia de São Paulo.
 */
export function chaveDoEnvio(
  leadId: string | null,
  telefone: string,
  textoHash: string,
  agora: Date = new Date(),
): string {
  return createHash("sha256")
    .update(`${leadId ?? "-"}|${waPhoneKey(telefone)}|${textoHash}|${hojeSP(agora)}`)
    .digest("hex");
}

/** Só dígitos, com DDI. Número brasileiro sem 55 ganha o 55. */
export function telefoneDeEnvio(raw: string | null | undefined): string | null {
  const d = String(raw ?? "").replace(/\D/g, "");
  if (d.length < 10) return null;
  if (d.length <= 11) return `55${d}`;
  return d;
}

export type ConfigDeEnvio = { liberado: boolean; numerosTeste: string[] };

export async function lerConfigDeEnvio(
  admin: SupabaseClient,
): Promise<ConfigDeEnvio | null> {
  const { data, error } = await admin
    .from("wa_envio_config")
    .select("liberado, numeros_teste")
    .eq("id", true)
    .maybeSingle();
  if (error || !data) return null;
  return {
    liberado: data.liberado === true,
    numerosTeste: ((data.numeros_teste ?? []) as string[]).map((n) => n.replace(/\D/g, "")),
  };
}

export function ehNumeroDeTeste(config: ConfigDeEnvio, telefone: string): boolean {
  const chave = waPhoneKey(telefone);
  return config.numerosTeste.some((n) => waPhoneKey(n) === chave);
}

export async function registrarLog(
  admin: SupabaseClient,
  linha: {
    envioId?: string | null;
    leadId?: string | null;
    evento: string;
    motivo?: string | null;
    origem?: string | null;
    userId?: string | null;
  },
): Promise<void> {
  const { error } = await admin.from("wa_envios_log").insert({
    envio_id: linha.envioId ?? null,
    lead_id: linha.leadId ?? null,
    evento: linha.evento,
    motivo: linha.motivo?.slice(0, 500) ?? null,
    origem: linha.origem ?? null,
    user_id: linha.userId ?? null,
  });
  // Sem telefone nem texto no log da Vercel: só o que identifica o registro.
  if (error) console.error(`[wa-envio] log ${linha.evento} falhou:`, error.message);
}

/** Envio sem confirmação, que trava o reenvio do mesmo texto. */
function semConfirmacao(e: Pick<EnvioRegistro, "status" | "liberado_em">): boolean {
  return (
    !e.liberado_em &&
    (e.status === "enviando" || e.status === "pendente" || e.status === "enviada")
  );
}

/**
 * Primeiros contatos de hoje: os leads novos que o app já viu (mensagens e
 * "Já chamei por fora"), os envios de primeiro contato de hoje que ainda não
 * viraram mensagem, e o "+1 feito fora do app".
 */
export async function contarPrimeirosContatosHoje(
  admin: SupabaseClient,
  agora: Date = new Date(),
): Promise<number> {
  const [leads, envios, fora] = await Promise.all([
    leadsNovosWhatsAppHoje(admin, agora),
    admin
      .from("wa_envios")
      .select("lead_id, status")
      .eq("tipo", "primeiro_contato")
      .gte("criado_em", inicioDoDiaSP(agora))
      .neq("status", "falhou"),
    admin
      .from("limites_dia_registros")
      .select("id", { count: "exact", head: true })
      .eq("dia", hojeSP(agora))
      .eq("tipo", "whatsapp_novo"),
  ]);
  for (const e of (envios.data ?? []) as { lead_id: string | null }[]) {
    if (e.lead_id) leads.add(e.lead_id);
  }
  return leads.size + (fora.error ? 0 : (fora.count ?? 0));
}

/** Primeiro contato = nenhuma mensagem do WhatsApp com ele, nem "chamei por fora". */
async function tipoDoEnvio(
  admin: SupabaseClient,
  lead: { id: string; contato_fora_em: string | null },
): Promise<TipoEnvio> {
  if (lead.contato_fora_em) return "conversa";
  const { count, error } = await admin
    .from("wa_messages")
    .select("id", { count: "exact", head: true })
    .eq("lead_id", lead.id);
  // Na dúvida, conta como primeiro contato: errar para o lado do limite.
  if (error) return "primeiro_contato";
  return (count ?? 0) > 0 ? "conversa" : "primeiro_contato";
}

/**
 * Envio igual (mesmo número e texto) que impede este.
 *
 *  - Sem saber se saiu (pedido em curso, ou erro/tempo esgotado sem id da
 *    Evolution): "pendente", até alguém conferir e liberar.
 *  - A Evolution aceitou (tem id) nas últimas 24 h: "já enviado", com o
 *    registro original. O status dele (pendente, um tique…) vai junto, e a
 *    tela avisa para conferir antes de reenviar.
 *  - Mais antigo que 24 h e ainda sem confirmação: "pendente".
 */
async function envioIgual(
  admin: SupabaseClient,
  telefone: string,
  textoHash: string,
  agora: Date,
): Promise<{ envio: EnvioRegistro; pendente: boolean } | null> {
  const { data, error } = await admin
    .from("wa_envios")
    .select(COLUNAS)
    .eq("texto_hash", textoHash)
    .neq("status", "falhou")
    .is("liberado_em", null)
    .order("criado_em", { ascending: false })
    .limit(50);
  if (error) throw new Error(`ler envios: ${error.message}`);
  const chave = waPhoneKey(telefone);
  const iguais = ((data ?? []) as EnvioRegistro[]).filter(
    (e) => waPhoneKey(e.telefone) === chave,
  );
  const incerto = iguais.find((e) => semSaberSeSaiu(e));
  if (incerto) return { envio: incerto, pendente: true };
  const recente = iguais.find(
    (e) => agora.getTime() - new Date(e.criado_em).getTime() < JANELA_DUPLICADO_MS,
  );
  if (recente) return { envio: recente, pendente: false };
  const travado = iguais.find(semConfirmacao);
  if (travado) return { envio: travado, pendente: true };
  return null;
}

/** Não se sabe se a mensagem saiu: pedido em curso, ou falha sem id da Evolution. */
function semSaberSeSaiu(e: Pick<EnvioRegistro, "status" | "provider_message_id">): boolean {
  return e.status === "enviando" || (e.status === "pendente" && !e.provider_message_id);
}

export async function enviarWhatsApp(
  admin: SupabaseClient,
  pedido: PedidoDeEnvio,
  agora: Date = new Date(),
): Promise<ResultadoDoEnvio> {
  const { origem, userId } = pedido;
  const texto = pedido.texto.trim();
  const bloquear = async (motivo: string, leadId: string | null, evento = "bloqueado_lead") => {
    await registrarLog(admin, { leadId, evento, motivo, origem, userId });
    return { resultado: "bloqueado" as const, motivo };
  };

  if (!texto) return { resultado: "bloqueado", motivo: "Mensagem vazia." };
  if (texto.length > MAX_TEXTO) {
    return { resultado: "bloqueado", motivo: `Mensagem com mais de ${MAX_TEXTO} caracteres.` };
  }

  const config = await lerConfigDeEnvio(admin);
  if (!config) {
    return {
      resultado: "bloqueado",
      motivo: "O envio pelo Radar ainda não está instalado no banco (falta a migração 0043).",
    };
  }

  // ------------------------------------------------------------- destino
  let leadId: string | null = null;
  let telefone: string | null;
  let tipo: TipoEnvio;

  if (pedido.leadId) {
    const { data: lead, error } = await admin
      .from("wa_leads")
      .select("id, phone_e164, whatsapp_existe, numero_errado_em, archived, contato_fora_em, is_group")
      .eq("id", pedido.leadId)
      .maybeSingle();
    if (error) throw new Error(`ler lead: ${error.message}`);
    if (!lead) return { resultado: "bloqueado", motivo: "Lead não encontrado." };
    leadId = lead.id as string;
    telefone = telefoneDeEnvio(lead.phone_e164 as string | null);
    if (!telefone) return bloquear("O lead não tem telefone para WhatsApp.", leadId);
    if (lead.is_group) return bloquear("Conversa de grupo não recebe envio.", leadId);
    if (lead.whatsapp_existe === false) {
      return bloquear("O WhatsApp respondeu que este número não tem conta.", leadId);
    }
    if (lead.numero_errado_em) return bloquear("O lead está marcado com número errado.", leadId);
    if (lead.archived) return bloquear("O lead está arquivado.", leadId);
    tipo = ehNumeroDeTeste(config, telefone)
      ? "teste"
      : await tipoDoEnvio(admin, {
          id: leadId,
          contato_fora_em: lead.contato_fora_em as string | null,
        });
  } else {
    telefone = telefoneDeEnvio(pedido.telefone);
    if (!telefone || !ehNumeroDeTeste(config, telefone)) {
      return bloquear("Sem lead, só dá para enviar a um número de teste cadastrado.", null);
    }
    tipo = "teste";
  }

  if (!config.liberado && !ehNumeroDeTeste(config, telefone)) {
    return bloquear(
      "O envio a leads ainda não foi liberado. Por enquanto só os números de teste recebem.",
      leadId,
      "bloqueado_liberacao",
    );
  }

  // ------------------------------------------------------ anti-duplicado
  const textoHash = hashDoTexto(texto);
  const igual = await envioIgual(admin, telefone, textoHash, agora);
  if (igual) {
    await registrarLog(admin, {
      envioId: igual.envio.id,
      leadId,
      evento: igual.pendente ? "bloqueado_pendente" : "bloqueado_duplicado",
      motivo: igual.pendente
        ? `Envio igual sem confirmação (${igual.envio.status})`
        : "Mesmo texto já enviado a este número nas últimas 24 h",
      origem,
      userId,
    });
    return igual.pendente
      ? { resultado: "pendente_bloqueado", envio: igual.envio }
      : { resultado: "ja_enviado", envio: igual.envio };
  }

  // ------------------------------------------------------ limite do dia
  if (tipo === "primeiro_contato") {
    const usados = await contarPrimeirosContatosHoje(admin, agora);
    if (usados >= LIMITE_WHATSAPP_NOVOS) {
      await registrarLog(admin, {
        leadId,
        evento: "bloqueado_limite",
        motivo: `${usados} primeiros contatos hoje (limite ${LIMITE_WHATSAPP_NOVOS})`,
        origem,
        userId,
      });
      return { resultado: "limite", usados, limite: LIMITE_WHATSAPP_NOVOS };
    }
  }

  // ------------------------------------------- reserva (a chave é a trava)
  const chave = chaveDoEnvio(leadId, telefone, textoHash, agora);
  const { data: criado, error: erroCriar } = await admin
    .from("wa_envios")
    .insert({
      chave,
      lead_id: leadId,
      telefone,
      texto,
      texto_hash: textoHash,
      tipo,
      origem,
      disparado_por: userId,
      status: "enviando",
    })
    .select(COLUNAS)
    .single();

  if (erroCriar) {
    if (erroCriar.code === "23505") {
      // Corrida: outra tentativa igual reservou a chave um instante antes.
      const { data: original } = await admin
        .from("wa_envios")
        .select(COLUNAS)
        .eq("chave", chave)
        .maybeSingle();
      if (original) {
        const e = original as EnvioRegistro;
        const pendente = semSaberSeSaiu(e);
        await registrarLog(admin, {
          envioId: e.id,
          leadId,
          evento: pendente ? "bloqueado_pendente" : "bloqueado_duplicado",
          motivo: "Tentativa simultânea do mesmo envio",
          origem,
          userId,
        });
        return pendente
          ? { resultado: "pendente_bloqueado", envio: e }
          : { resultado: "ja_enviado", envio: e };
      }
      return bloquear("Envio igual em andamento. Atualize a página.", leadId, "bloqueado_duplicado");
    }
    throw new Error(`reservar envio: ${erroCriar.message}`);
  }

  const envio = criado as EnvioRegistro;

  // ------------------------------------------------------------- envio
  const provider = getWhatsAppProvider();
  try {
    const r = await provider.sendText(telefone, texto);
    const status: StatusDoEnvio = r.status ?? "pendente";
    const { data: atualizado } = await admin
      .from("wa_envios")
      .update({
        provider_message_id: r.providerMessageId,
        status,
        status_evolution: r.statusBruto,
        enviado_em: new Date().toISOString(),
        status_em: new Date().toISOString(),
      })
      .eq("id", envio.id)
      .select(COLUNAS)
      .single();

    await registrarLog(admin, {
      envioId: envio.id,
      leadId,
      evento: "enviado",
      motivo: `${tipo}; Evolution: ${r.statusBruto ?? "sem status"}`,
      origem,
      userId,
    });
    console.log(`[wa-envio] enviado envio=${envio.id} lead=${leadId ?? "-"} tipo=${tipo}`);

    // A mensagem entra na conversa do lead já, sem esperar o webhook. Teste
    // sem lead não entra: viraria um lead novo com o número do dono.
    if (r.mensagem && leadId) {
      try {
        await ingestMessages(admin, provider.id, [r.mensagem]);
      } catch (err) {
        console.error(
          `[wa-envio] gravar mensagem do envio ${envio.id}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    // O primeiro tique pode chegar pelo webhook antes de o id do envio estar
    // gravado. Relê o que já veio para esse id.
    let envioFinal = (atualizado as EnvioRegistro | null) ?? envio;
    if (r.providerMessageId && provider.statusUpdates) {
      try {
        const t = await aplicarTiquesGuardados(
          admin,
          provider.id,
          [r.providerMessageId],
          provider.statusUpdates.bind(provider),
        );
        if (t && t.envios > 0) {
          const { data: relido } = await admin
            .from("wa_envios")
            .select(COLUNAS)
            .eq("id", envio.id)
            .single();
          if (relido) envioFinal = relido as EnvioRegistro;
        }
      } catch (err) {
        console.error(
          `[wa-envio] tiques do envio ${envio.id}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    return { resultado: "enviado", envio: envioFinal };
  } catch (err) {
    const definitivo = err instanceof ErroDeEnvio && err.definitivo;
    const mensagem =
      err instanceof Error ? err.message.slice(0, 300) : "Falha desconhecida no envio.";
    // Falha definitiva: a Evolution recusou, nada saiu. Qualquer outra: não se
    // sabe, então fica pendente e trava o reenvio igual.
    const status: StatusDoEnvio = definitivo ? "falhou" : "pendente";
    const { data: atualizado } = await admin
      .from("wa_envios")
      .update({
        status,
        erro: mensagem,
        status_em: new Date().toISOString(),
        // Recusa definitiva solta a chave: corrigido o problema (número,
        // configuração), o mesmo texto pode ser tentado de novo hoje.
        ...(definitivo ? { chave: `${chave}:falhou:${envio.id}` } : {}),
      })
      .eq("id", envio.id)
      .select(COLUNAS)
      .single();
    await registrarLog(admin, {
      envioId: envio.id,
      leadId,
      evento: "erro",
      motivo: `${definitivo ? "recusado" : "sem confirmação"}: ${mensagem}`,
      origem,
      userId,
    });
    console.error(`[wa-envio] erro envio=${envio.id} definitivo=${definitivo}`);
    return {
      resultado: "erro",
      envio: (atualizado as EnvioRegistro | null) ?? { ...envio, status, erro: mensagem },
      mensagem: definitivo
        ? mensagem
        : "Sem confirmação da Evolution: confira a conversa no WhatsApp antes de reenviar.",
    };
  }
}

/**
 * Libera o reenvio do mesmo texto depois que alguém conferiu a conversa.
 * Não apaga nada: o envio continua no histórico, com quem liberou e por quê.
 */
export async function liberarEnvio(
  admin: SupabaseClient,
  envioId: string,
  motivo: string,
  userId: string | null,
): Promise<{ ok: true; envio: EnvioRegistro } | { ok: false; error: string }> {
  const { data: atual } = await admin
    .from("wa_envios")
    .select("chave")
    .eq("id", envioId)
    .maybeSingle();
  if (!atual) return { ok: false, error: "Envio não encontrado." };
  const { data, error } = await admin
    .from("wa_envios")
    .update({
      liberado_em: new Date().toISOString(),
      liberado_por: userId,
      liberado_motivo: motivo.slice(0, 300),
      // Solta a chave do dia, para o reenvio conferido poder ser gravado.
      chave: `${atual.chave as string}:liberado:${envioId}`,
    })
    .eq("id", envioId)
    .is("liberado_em", null)
    .select(COLUNAS)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "Envio não encontrado ou já liberado." };
  const envio = data as EnvioRegistro;
  await registrarLog(admin, {
    envioId,
    leadId: envio.lead_id,
    evento: "liberado",
    motivo: motivo.slice(0, 300),
    origem: "manual",
    userId,
  });
  return { ok: true, envio };
}

/**
 * Acompanha os envios sem status final: lê as mensagens mais recentes da
 * Evolution (onde os tiques ficam guardados mesmo sem o webhook avisar) e
 * leva o status ao envio e à mensagem do Radar.
 *
 * Só lê: nada é enviado. Uma ou duas páginas bastam para os envios do dia.
 */
export async function atualizarStatusDosEnvios(
  admin: SupabaseClient,
  opts: { leadId?: string | null; paginas?: number } = {},
): Promise<{ conferidos: number; atualizados: number; naoEncontrados: number }> {
  // Na ficha de um lead, até 30 dias: um envio que ficou no relógio além de
  // 3 dias saía da conferência e o aviso "Envio pendente" não sumia mais
  // (#212: envio de 23/12 ainda "pendente" em 30/12).
  const dias = opts.leadId ? 30 : 3;
  const desde = new Date(Date.now() - dias * 24 * 60 * 60_000).toISOString();
  let q = admin
    .from("wa_envios")
    .select("id, lead_id, status, provider_message_id, tipo, criado_em")
    .not("provider_message_id", "is", null)
    .in("status", ["enviando", "pendente", "enviada", "entregue"])
    .gte("criado_em", desde)
    .limit(200);
  if (opts.leadId) q = q.eq("lead_id", opts.leadId);
  const { data, error } = await q;
  if (error) throw new Error(`ler envios: ${error.message}`);
  type Linha = {
    id: string;
    lead_id: string | null;
    status: StatusDoEnvio;
    provider_message_id: string;
    tipo: TipoEnvio;
    criado_em: string;
  };
  const abertos = new Map(((data ?? []) as Linha[]).map((e) => [e.provider_message_id, e]));
  const resultado = { conferidos: abertos.size, atualizados: 0, naoEncontrados: 0 };
  if (abertos.size === 0) return resultado;

  const provider = getWhatsAppProvider();
  // As páginas vêm da mais recente para a mais antiga. Com envio antigo em
  // aberto, segue até passar da data dele (no máximo 10 páginas).
  const maisAntigo = Math.min(
    ...[...abertos.values()].map((e) => new Date(e.criado_em).getTime()),
  );
  // Só na ficha de um lead e sem número de páginas pedido: a conferência
  // geral continua em 2 páginas (revisão da Muse no #214).
  const antigo =
    !!opts.leadId && opts.paginas == null && Date.now() - maisAntigo > 2 * 24 * 60 * 60_000;
  const paginas = antigo ? 10 : Math.min(Math.max(opts.paginas ?? 2, 1), 5);
  const achados = new Map<string, StatusDoEnvio>();
  const mensagensDoLead: NormalizedMessage[] = [];
  for (let pagina = 1; pagina <= paginas && achados.size < abertos.size; pagina++) {
    const p = await provider.fetchMessagesPage({ page: pagina, pageSize: 100 });
    const datas = p.mensagens.map((m) => new Date(m.sentAt).getTime()).filter((t) => !Number.isNaN(t));
    for (const m of p.mensagens) {
      const envio = abertos.get(m.providerMessageId);
      if (!envio || m.direction !== "out" || !m.status) continue;
      achados.set(m.providerMessageId, m.status);
      if (envio.lead_id) mensagensDoLead.push(m);
    }
    if (p.brutas < 100) break;
    // Já passou do envio mais antigo em aberto: as próximas são mais velhas.
    if (datas.length > 0 && Math.min(...datas) < maisAntigo - 60 * 60_000) break;
  }

  // A mensagem do lead vai pela ingestão: grava se faltar e anda o status
  // (o gatilho da 0043 leva o status ao envio).
  if (mensagensDoLead.length > 0) await ingestMessages(admin, provider.id, mensagensDoLead);

  // E o envio anda direto também: vale para teste sem lead e para o caso de
  // a mensagem estar gravada com outro id.
  const agora = new Date().toISOString();
  for (const [id, status] of achados) {
    const envio = abertos.get(id)!;
    if (!statusDoEnvioAvanca(envio.status, status)) continue;
    const { error: e } = await admin
      .from("wa_envios")
      .update({ status, status_em: agora })
      .eq("id", envio.id);
    if (!e) resultado.atualizados += 1;
  }
  resultado.naoEncontrados = abertos.size - achados.size;
  return resultado;
}
