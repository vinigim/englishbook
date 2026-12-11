import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { acharDuplicados, type LeadDup, type MotivoDup } from "@/lib/leads/duplicados";
import type { Lead } from "../../../leads-types";
import { formatPhoneBR, instagramDoLead, leadDisplayName } from "../../../leads-shared";
import { VoltarAoRadar } from "../VoltarAoRadar";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Possíveis duplicados — Radar de Leads",
};

const MOTIVO_LABEL: Record<MotivoDup, string> = {
  instagram: "mesmo Instagram",
  telefone: "mesmo telefone",
  nome: "mesmo nome",
};

export default async function DuplicadosPage() {
  const supabase = await createClient();
  const { data } = await supabase
    .from("wa_leads")
    .select("id, display_name, sheet_name, clinic_name, phone_e164, instagram, extra")
    .eq("archived", false)
    .eq("is_group", false)
    .limit(3000);

  const leads: LeadDup[] = ((data ?? []) as Lead[]).map((l) => ({
    id: l.id,
    nome: leadDisplayName(l),
    instagram: instagramDoLead(l),
    telefone: l.phone_e164,
  }));
  const grupos = acharDuplicados(leads);

  return (
    <div>
      <div className="mb-6">
        <VoltarAoRadar />
        <h1 className="font-display text-3xl text-ink tracking-tight mt-2">
          Possíveis duplicados
        </h1>
        <p className="text-muted text-sm mt-1">
          Cards que parecem ser a mesma clínica ou pessoa. O mesmo Instagram
          pode ser a clínica de vários médicos, então confira antes. Para juntar,
          abra a ficha de um deles e use &quot;Juntar com outro lead&quot; com o
          telefone do outro. Juntar não tem volta.
        </p>
      </div>

      {grupos.length === 0 ? (
        <p className="text-sm text-muted">Nenhum possível duplicado agora.</p>
      ) : (
        <>
          <p className="text-sm text-muted mb-4">
            {grupos.length} {grupos.length === 1 ? "grupo" : "grupos"}.
          </p>
          <ul className="space-y-4">
            {grupos.map((g) => (
              <li key={g.leads[0].id} className="border border-line p-3">
                <p className="text-xs uppercase tracking-wide text-muted mb-2">
                  {g.motivos.map((m) => MOTIVO_LABEL[m]).join(" · ")}
                </p>
                <ul className="space-y-1">
                  {g.leads.map((l) => (
                    <li key={l.id} className="text-sm flex flex-wrap gap-x-3">
                      <Link
                        href={`/derma-lux/leads/${l.id}`}
                        className="text-ink underline hover:text-accent"
                      >
                        {l.nome}
                      </Link>
                      <span className="text-muted">
                        {[l.telefone ? formatPhoneBR(l.telefone) : null, l.instagram ? `@${l.instagram}` : null]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
