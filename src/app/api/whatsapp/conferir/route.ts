import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { tryCreateAdminClient } from "@/lib/supabase/admin";
import { getWhatsAppProvider } from "@/lib/whatsapp";
import { aplicarStatus } from "@/lib/whatsapp/ingest";
import type { NormalizedMessage, StatusEnvio } from "@/lib/whatsapp/provider";
import { waJidPhone, waPhoneKey } from "@/lib/leads/phone";
import { formatPhoneBR } from "@/app/derma-lux/leads-shared";
import type { ConversaFaltando, ResultadoConferencia } from "@/lib/whatsapp/conferencia";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Confere o WhatsApp contra o Radar, nos últimos dias.
 *
 * Lê as mensagens recentes guardadas na Evolution e faz duas coisas:
 *
 *  1. Acerta o status das mensagens nossas que o Radar já tem (o tique de
 *     entrega pode não ter chegado pelo webhook). Só o status anda: nenhuma
 *     mensagem é criada, apagada ou juntada aqui.
 *  2. Lista o que está no WhatsApp e não entrou no Radar: mensagens com
 *     telefone que não estão no banco, e conversas que chegaram só com LID.
 *
 * Nunca envia nada.
 */

const DIAS = 7;
const POR_PAGINA = 100;
const MAX_PAGINAS = 10;
const LIMITE_MS = 40_000;
/** Mensagem dos últimos minutos pode estar a caminho pelo webhook. */
const ATRASO_TOLERADO_MS = 3 * 60_000;
const LOTE = 200;

export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const adminResult = tryCreateAdminClient();
  if (!adminResult.ok) {
    return NextResponse.json({ error: "admin_not_configured" }, { status: 500 });
  }
  const admin = adminResult.admin;

  const inicio = Date.now();
  const corte = inicio - DIAS * 24 * 60 * 60_000;
  const provider = getWhatsAppProvider();

  const mensagens: NormalizedMessage[] = [];
  const lids = new Map<string, number>();
  let lidas = 0;
  let maisAntiga: string | null = null;
  let completo = false;

  try {
    for (let pagina = 1; pagina <= MAX_PAGINAS; pagina++) {
      if (Date.now() - inicio > LIMITE_MS) break;
      const p = await provider.fetchMessagesPage({ page: pagina, pageSize: POR_PAGINA });
      lidas += p.brutas;

      let passouDoCorte = false;
      for (const m of p.mensagens) {
        const t = Date.parse(m.sentAt);
        if (t < corte) {
          passouDoCorte = true;
          continue;
        }
        if (!maisAntiga || m.sentAt < maisAntiga) maisAntiga = m.sentAt;
        if (!m.isGroup) mensagens.push(m);
      }
      for (const pend of p.pendentes) {
        const t = Date.parse(pend.resumo.sentAt);
        if (t < corte) {
          passouDoCorte = true;
          continue;
        }
        lids.set(pend.lid, (lids.get(pend.lid) ?? 0) + 1);
      }
      if (passouDoCorte || p.brutas < POR_PAGINA) {
        completo = true;
        break;
      }
    }
  } catch (err) {
    return NextResponse.json(
      {
        error: "evolution_falhou",
        message: err instanceof Error ? err.message.slice(0, 300) : "erro",
      },
      { status: 502 },
    );
  }

  // ----------------------------------------------- o que o Radar já tem
  const ids = [...new Set(mensagens.map((m) => m.providerMessageId))];
  const noBanco = new Set<string>();
  for (let i = 0; i < ids.length; i += LOTE) {
    const { data, error } = await admin
      .from("wa_messages")
      .select("provider_message_id")
      .eq("provider", provider.id)
      .in("provider_message_id", ids.slice(i, i + LOTE));
    if (error) {
      return NextResponse.json({ error: "db", message: error.message }, { status: 500 });
    }
    for (const r of (data ?? []) as { provider_message_id: string }[]) {
      noBanco.add(r.provider_message_id);
    }
  }

  // ------------------------------------------------- 1. status
  const tiques = mensagens
    .filter((m) => m.direction === "out" && m.status && noBanco.has(m.providerMessageId))
    .map((m) => ({ providerMessageId: m.providerMessageId, status: m.status as StatusEnvio }));
  const status = await aplicarStatus(admin, provider.id, tiques);

  // ------------------------------------------- 2. o que não entrou
  const porTelefone = new Map<string, ConversaFaltando & { chave: string }>();
  for (const m of mensagens) {
    if (noBanco.has(m.providerMessageId)) continue;
    if (inicio - Date.parse(m.sentAt) < ATRASO_TOLERADO_MS) continue;
    const e164 = waJidPhone(m.phoneE164);
    const chave = e164 ? waPhoneKey(e164) : null;
    if (!e164 || !chave) continue;
    let c = porTelefone.get(chave);
    if (!c) {
      c = {
        chave,
        telefone: formatPhoneBR(e164),
        nome: null,
        leadId: null,
        nossas: 0,
        deles: 0,
        ultima: m.sentAt,
      };
      porTelefone.set(chave, c);
    }
    if (m.direction === "out") c.nossas += 1;
    else {
      c.deles += 1;
      if (m.pushName && /\p{L}/u.test(m.pushName)) c.nome = m.pushName;
    }
    if (m.sentAt > c.ultima) c.ultima = m.sentAt;
  }

  const chaves = [...porTelefone.keys()];
  for (let i = 0; i < chaves.length; i += LOTE) {
    const { data } = await admin
      .from("wa_leads")
      .select("id, phone_key, display_name, sheet_name, clinic_name")
      .in("phone_key", chaves.slice(i, i + LOTE));
    for (const l of (data ?? []) as {
      id: string;
      phone_key: string;
      display_name: string | null;
      sheet_name: string | null;
      clinic_name: string | null;
    }[]) {
      const c = porTelefone.get(l.phone_key);
      if (!c) continue;
      c.leadId = l.id;
      c.nome = l.display_name || l.sheet_name || l.clinic_name || c.nome;
    }
  }

  const faltando = [...porTelefone.values()]
    .map(({ chave: _c, ...resto }) => resto)
    .sort((a, b) => b.ultima.localeCompare(a.ultima));

  const resultado: ResultadoConferencia = {
    lidas,
    desde: maisAntiga,
    completo,
    statusAtualizados: status.atualizadas,
    passaramAContar: status.passaramAContar,
    faltando,
    semIdentificacao: {
      conversas: lids.size,
      mensagens: [...lids.values()].reduce((a, b) => a + b, 0),
    },
  };
  return NextResponse.json(resultado);
}
