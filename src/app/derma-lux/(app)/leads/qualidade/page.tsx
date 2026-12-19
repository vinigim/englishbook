import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import type { Lead } from "../../../leads-types";
import { leadDisplayName } from "../../../leads-shared";
import {
  origemDoDado,
  PENDENCIA_ROTULO,
  pendenciasDoLead,
  precisaValidar,
  type Pendencia,
} from "@/lib/leads/qualidade";
import { VoltarAoRadar } from "../VoltarAoRadar";
import { ValidarDado } from "./ValidarDado";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Qualidade dos dados — Radar de Leads",
};

const COLS =
  "id, display_name, sheet_name, clinic_name, phone_e164, instagram, city, specialty, extra, status, archived, is_group, numero_errado_em, whatsapp_existe, validacao_celular, validacao_instagram";

const ORDEM: Pendencia[] = ["telefone", "nome_completo", "cidade", "especialidade", "instagram"];
const MOSTRAR = 40;

export default async function QualidadePage() {
  const supabase = await createClient();
  const leads: Lead[] = [];
  let erro: string | null = null;
  for (let de = 0; de < 10_000; de += 1000) {
    const { data, error } = await supabase
      .from("wa_leads")
      .select(COLS)
      .eq("archived", false)
      .eq("is_group", false)
      .order("id")
      .range(de, de + 999);
    if (error) {
      erro = error.message;
      break;
    }
    leads.push(...((data ?? []) as unknown as Lead[]));
    if ((data ?? []).length < 1000) break;
  }
  // Descartado não precisa de dado completo: não vai ser chamado.
  const ativos = leads.filter((l) => l.status !== "descartado");

  const aValidar = ativos.flatMap((l) =>
    (["celular", "instagram"] as const)
      .filter((campo) => precisaValidar(l, campo))
      .map((campo) => ({ lead: l, campo, origem: origemDoDado(l, campo) })),
  );

  const porPendencia = new Map<Pendencia, Lead[]>();
  for (const l of ativos) {
    for (const p of pendenciasDoLead(l)) {
      porPendencia.set(p, [...(porPendencia.get(p) ?? []), l]);
    }
  }

  return (
    <div>
      <div className="mb-6">
        <VoltarAoRadar />
        <h1 className="font-display text-3xl text-ink tracking-tight mt-2">
          Qualidade dos dados
        </h1>
        <p className="text-muted text-sm mt-1">
          Celular e Instagram achados em site de terceiro, com confiança média,
          ficam fora da Fila do dia até você aprovar. Rejeitar tira o canal sem
          apagar nada, e dá para desfazer na ficha do lead.
        </p>
      </div>

      {erro ? (
        <p className="text-sm text-accent">
          {/validacao_/.test(erro) ? "Falta rodar a migração 0040 no Supabase." : erro}
        </p>
      ) : null}

      <section>
        <h2 className="text-sm font-medium text-ink">
          Validar: confiança média ({aValidar.length})
        </h2>
        {aValidar.length === 0 ? (
          <p className="text-sm text-muted mt-2">Nada esperando validação.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line border-y border-line">
            {aValidar.map(({ lead, campo, origem }) => (
              <li key={`${lead.id}-${campo}`} className="py-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <Link href={`/derma-lux/leads/${lead.id}`} className="underline text-ink">
                      {leadDisplayName(lead)}
                    </Link>
                    <span className="text-muted">
                      {" · "}
                      {campo === "celular" ? lead.phone_e164 : `@${lead.instagram}`}
                      {" · "}
                      {origem.site ? `fonte: ${origem.site}` : "fonte não informada"}
                      {lead.city ? ` · ${lead.city}` : ""}
                    </span>
                  </div>
                  <ValidarDado leadId={lead.id} campo={campo} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-8 space-y-6">
        <h2 className="text-sm font-medium text-ink">Pendências</h2>
        {ORDEM.map((p) => {
          const lista = porPendencia.get(p) ?? [];
          if (lista.length === 0) return null;
          return (
            <details key={p}>
              <summary className="cursor-pointer text-sm text-ink">
                {PENDENCIA_ROTULO[p]} ({lista.length})
              </summary>
              <ul className="mt-2 space-y-1 text-sm">
                {lista.slice(0, MOSTRAR).map((l) => (
                  <li key={l.id}>
                    <Link href={`/derma-lux/leads/${l.id}`} className="underline text-ink">
                      {leadDisplayName(l)}
                    </Link>
                  </li>
                ))}
              </ul>
              {lista.length > MOSTRAR ? (
                <p className="text-xs text-muted mt-1">
                  Mostrando {MOSTRAR} de {lista.length}.
                </p>
              ) : null}
            </details>
          );
        })}
      </section>
    </div>
  );
}
