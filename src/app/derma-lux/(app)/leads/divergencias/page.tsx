import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { Alert } from "@/components/ui/Badge";
import {
  carregarDivergencias,
  DIVERGENCIA_ROTULO,
  type TipoDivergencia,
} from "../../../divergencias-data";
import { relativeDays } from "../../../leads-shared";
import { VoltarAoRadar } from "../VoltarAoRadar";
import { ConferirWhatsApp } from "./ConferirWhatsApp";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Divergências do WhatsApp — Radar de Leads",
};

/** A ordem dos grupos: o que mais engana primeiro. */
const ORDEM: TipoDivergencia[] = [
  "falhou",
  "pendente",
  "sem_entrega",
  "por_fora_sem_mensagem",
  "carimbo_sem_mensagem",
];

export default async function DivergenciasPage() {
  const supabase = await createClient();
  const r = await carregarDivergencias(supabase);

  return (
    <div>
      <div className="mb-6">
        <VoltarAoRadar />
        <h1 className="font-display text-3xl text-ink tracking-tight mt-2">
          Divergências do WhatsApp
        </h1>
        <p className="text-muted text-sm mt-1">
          Marcas do app que nenhuma mensagem entregue confirma, e conversas do
          WhatsApp que não entraram no Radar, nos últimos 30 dias. Nada aqui é
          corrigido sozinho: abra o lead e decida.
        </p>
        <p className="text-muted text-sm mt-1">
          Os tiques de entrega só passaram a ser gravados agora. Antes de ler a
          lista de mensagens sem entrega, toque em Conferir com o WhatsApp.
        </p>
      </div>

      <ConferirWhatsApp />

      {!r.ok ? (
        <Alert variant="danger" title="Não consegui ler as divergências">
          {/relation|view|wa_ultima_saida|status/i.test(r.erro)
            ? "A migração 0039 ainda não foi rodada no Supabase."
            : r.erro}
        </Alert>
      ) : r.itens.length === 0 ? (
        <p className="text-sm text-muted mt-6">
          Nenhuma marca sem confirmação nos últimos 30 dias.
        </p>
      ) : (
        <div className="mt-6 space-y-6">
          {ORDEM.map((tipo) => {
            const itens = r.itens.filter((i) => i.tipo === tipo);
            if (itens.length === 0) return null;
            return (
              <section key={tipo}>
                <h2 className="text-sm font-medium text-ink">
                  {DIVERGENCIA_ROTULO[tipo]} ({itens.length})
                </h2>
                <ul className="mt-2 divide-y divide-line border-y border-line">
                  {itens.map((i) => (
                    <li key={`${tipo}-${i.leadId}`} className="py-2 flex items-center justify-between gap-3 text-sm">
                      <Link
                        href={`/derma-lux/leads/${i.leadId}`}
                        className="text-ink underline min-w-0 truncate"
                      >
                        {i.nome}
                      </Link>
                      <span className="text-xs text-muted whitespace-nowrap">
                        {relativeDays(i.quando)}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
