import type { SupabaseClient } from "@supabase/supabase-js";
import { hojeSP } from "@/app/derma-lux/fila-do-dia";

const PAGINA = 1000;

/** Meia-noite de hoje em São Paulo (UTC−3 o ano todo desde 2019), em ISO. */
export function inicioDoDiaSP(agora: Date = new Date()): string {
  return new Date(`${hojeSP(agora)}T00:00:00-03:00`).toISOString();
}

/**
 * Os leads que receberam a PRIMEIRA mensagem nossa no WhatsApp hoje (WhatsApp
 * do Radar ou "Já chamei por fora"), sem nenhuma conversa antes.
 *
 * Recebe o cliente de fora para servir aos dois lados: a tela (cliente da
 * sessão, com RLS) e a rota de envio (service role), que precisa contar o
 * limite do dia antes de mandar.
 */
export async function leadsNovosWhatsAppHoje(
  supabase: SupabaseClient,
  agora: Date = new Date(),
): Promise<Set<string>> {
  const inicio = inicioDoDiaSP(agora);

  const lerSaidas = (comStatus: boolean) => {
    let q = supabase
      .from("wa_messages")
      .select("lead_id")
      .eq("direction", "out")
      .gte("sent_at", inicio)
      .not("lead_id", "is", null);
    // Pendente (relógio) e falhou não são contato feito (0039). Sem status
    // (histórico antigo) continua contando, como antes.
    if (comStatus) q = q.or("status.is.null,status.in.(enviada,entregue,lida)");
    return q.limit(PAGINA);
  };
  let { data: saidas, error } = await lerSaidas(true);
  // Sem a migração 0039 a coluna status não existe: conta como antes.
  if (error) ({ data: saidas, error } = await lerSaidas(false));
  if (error) return new Set();
  const candidatos = new Set((saidas ?? []).map((m) => m.lead_id as string));

  const { data: porFora } = await supabase
    .from("wa_leads")
    .select("id")
    .gte("contato_fora_em", inicio)
    .limit(PAGINA);
  for (const l of porFora ?? []) candidatos.add(l.id as string);
  if (candidatos.size === 0) return new Set();

  // Uma contagem por lead: são dezenas por dia, e trazer o histórico inteiro
  // de cada um esbarraria no corte de 1.000 linhas do PostgREST.
  const novos = await Promise.all(
    [...candidatos].map(async (id) => {
      const { count, error: e } = await supabase
        .from("wa_messages")
        .select("id", { count: "exact", head: true })
        .eq("lead_id", id)
        .lt("sent_at", inicio);
      return !e && (count ?? 0) === 0 ? id : null;
    }),
  );
  return new Set(novos.filter((id): id is string => id !== null));
}
