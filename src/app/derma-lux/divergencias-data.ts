import type { SupabaseClient } from "@supabase/supabase-js";
import type { Lead } from "./leads-types";
import { leadDisplayName } from "./leads-shared";

/**
 * Marcas do app que nenhuma mensagem confirma.
 *
 * O Radar só sabe que uma mensagem saiu quando ela volta do WhatsApp com
 * tique. Tudo que diz "mandei" sem esse tique aparece aqui, para o dono não
 * presumir contato feito:
 *
 *  - por_fora_sem_mensagem: "Já chamei por fora" marcado, e nenhuma mensagem
 *    nossa para o lead passou pelo WhatsApp do Radar perto dessa data;
 *  - sem_entrega: a última mensagem nossa ficou em um tique (enviada) por
 *    mais de 2 horas;
 *  - pendente: ficou no relógio por mais de 15 minutos;
 *  - falhou: o WhatsApp recusou;
 *  - carimbo_sem_mensagem: o lead diz que recebeu mensagem nossa, mas não há
 *    mensagem nossa gravada para ele.
 *
 * Só lê. Nada aqui muda marca ou mensagem: corrigir é decisão do dono.
 */
export type TipoDivergencia =
  | "por_fora_sem_mensagem"
  | "sem_entrega"
  | "pendente"
  | "falhou"
  | "carimbo_sem_mensagem";

export type Divergencia = {
  leadId: string;
  nome: string;
  tipo: TipoDivergencia;
  /** Data da marca ou da mensagem que a divergência aponta. */
  quando: string | null;
};

export const DIVERGENCIA_ROTULO: Record<TipoDivergencia, string> = {
  por_fora_sem_mensagem: "Marcado como chamado por fora, sem mensagem no WhatsApp do Radar",
  sem_entrega: "Mensagem com um tique só, sem confirmação de entrega (últimos 7 dias)",
  pendente: "Mensagem parada no relógio, não saiu do celular",
  falhou: "O WhatsApp recusou a mensagem",
  carimbo_sem_mensagem: "Marcado como mandei, mas nenhuma mensagem nossa gravada",
};

const MIN = 60_000;
const ESPERA_ENTREGA_MS = 120 * MIN;
const ESPERA_PENDENTE_MS = 15 * MIN;
/** Folga entre a marca "por fora" e uma mensagem pelo Radar que a confirme. */
const FOLGA_FORA_MS = 3 * 24 * 60 * MIN;
const JANELA_DIAS = 30;
/**
 * "Sem entrega" só olha a última semana, que é o que a conferência com o
 * WhatsApp relê. Antes da 0039 os tiques de entrega não eram gravados, e
 * uma mensagem de três semanas atrás ficaria "enviada" para sempre.
 */
const JANELA_ENTREGA_DIAS = 7;
const LOTE = 200;

const LEAD_COLS = "id, display_name, sheet_name, clinic_name, phone_e164, last_outbound_at, contato_fora_em";

type Saida = { lead_id: string; sent_at: string; status: string | null };

async function ultimasSaidas(
  supabase: SupabaseClient,
  ids: string[],
): Promise<Map<string, Saida>> {
  const mapa = new Map<string, Saida>();
  for (let i = 0; i < ids.length; i += LOTE) {
    const { data, error } = await supabase
      .from("wa_ultima_saida")
      .select("lead_id, sent_at, status")
      .in("lead_id", ids.slice(i, i + LOTE));
    if (error) throw new Error(error.message);
    for (const s of (data ?? []) as Saida[]) mapa.set(s.lead_id, s);
  }
  return mapa;
}

export type ResultadoDivergencias =
  | { ok: true; itens: Divergencia[] }
  | { ok: false; erro: string };

export async function carregarDivergencias(
  supabase: SupabaseClient,
  agora: Date = new Date(),
): Promise<ResultadoDivergencias> {
  const desde = new Date(agora.getTime() - JANELA_DIAS * 24 * 60 * MIN).toISOString();

  try {
    // Leads com alguma marca de saída nos últimos 30 dias.
    const [porFora, porCarimbo, porStatus] = await Promise.all([
      supabase
        .from("wa_leads")
        .select(LEAD_COLS)
        .eq("archived", false)
        .gte("contato_fora_em", desde)
        .limit(1000),
      supabase
        .from("wa_leads")
        .select(LEAD_COLS)
        .eq("archived", false)
        .gte("last_outbound_at", desde)
        .limit(1000),
      // Mensagem pendente ou recusada não acerta last_outbound_at: sem esta
      // leitura, o lead cuja única mensagem falhou nunca apareceria aqui.
      supabase
        .from("wa_ultima_saida")
        .select("lead_id")
        .gte("sent_at", desde)
        .in("status", ["pendente", "falhou"])
        .limit(1000),
    ]);
    if (porFora.error) throw new Error(porFora.error.message);
    if (porCarimbo.error) throw new Error(porCarimbo.error.message);
    if (porStatus.error) throw new Error(porStatus.error.message);

    const leads = new Map<string, Lead>();
    for (const l of [...(porFora.data ?? []), ...(porCarimbo.data ?? [])] as Lead[]) {
      leads.set(l.id, l);
    }
    const faltam = ((porStatus.data ?? []) as { lead_id: string }[])
      .map((r) => r.lead_id)
      .filter((id) => !leads.has(id));
    for (let i = 0; i < faltam.length; i += LOTE) {
      const { data, error } = await supabase
        .from("wa_leads")
        .select(LEAD_COLS)
        .eq("archived", false)
        .in("id", faltam.slice(i, i + LOTE));
      if (error) throw new Error(error.message);
      for (const l of (data ?? []) as Lead[]) leads.set(l.id, l);
    }
    const saidas = await ultimasSaidas(supabase, [...leads.keys()]);

    const itens: Divergencia[] = [];
    for (const lead of leads.values()) {
      const nome = leadDisplayName(lead);
      const saida = saidas.get(lead.id) ?? null;

      if (lead.contato_fora_em && lead.contato_fora_em >= desde) {
        const marca = new Date(lead.contato_fora_em).getTime();
        const confirmada =
          saida != null &&
          saida.status !== "falhou" &&
          saida.status !== "pendente" &&
          new Date(saida.sent_at).getTime() >= marca - FOLGA_FORA_MS;
        if (!confirmada) {
          itens.push({ leadId: lead.id, nome, tipo: "por_fora_sem_mensagem", quando: lead.contato_fora_em });
        }
      }

      if (lead.last_outbound_at && lead.last_outbound_at >= desde && !saida) {
        itens.push({ leadId: lead.id, nome, tipo: "carimbo_sem_mensagem", quando: lead.last_outbound_at });
        continue;
      }
      if (saida && saida.sent_at >= desde) {
        const idade = agora.getTime() - new Date(saida.sent_at).getTime();
        if (saida.status === "falhou") {
          itens.push({ leadId: lead.id, nome, tipo: "falhou", quando: saida.sent_at });
        } else if (saida.status === "pendente" && idade > ESPERA_PENDENTE_MS) {
          itens.push({ leadId: lead.id, nome, tipo: "pendente", quando: saida.sent_at });
        } else if (
          saida.status === "enviada" &&
          idade > ESPERA_ENTREGA_MS &&
          idade < JANELA_ENTREGA_DIAS * 24 * 60 * MIN
        ) {
          itens.push({ leadId: lead.id, nome, tipo: "sem_entrega", quando: saida.sent_at });
        }
      }
    }

    // A mais recente primeiro: é a que ainda dá tempo de corrigir.
    itens.sort((a, b) => (b.quando ?? "").localeCompare(a.quando ?? ""));
    return { ok: true, itens };
  } catch (err) {
    return { ok: false, erro: err instanceof Error ? err.message : "erro ao ler" };
  }
}
