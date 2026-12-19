"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Alert } from "@/components/ui/Badge";
import type { ResultadoConferencia } from "@/lib/whatsapp/conferencia";
import { relativeDays } from "../../../leads-shared";

/**
 * Lê o WhatsApp dos últimos 7 dias e compara com o Radar. Acerta os tiques
 * das mensagens que o Radar já tem e lista o que não entrou. Não envia nada.
 */
export function ConferirWhatsApp() {
  const router = useRouter();
  const [rodando, setRodando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [r, setR] = useState<ResultadoConferencia | null>(null);

  async function conferir() {
    setRodando(true);
    setErro(null);
    try {
      const res = await fetch("/api/whatsapp/conferir");
      const json = await res.json();
      if (!res.ok) {
        setErro(json?.message ?? json?.error ?? "Não consegui conferir.");
        return;
      }
      setR(json as ResultadoConferencia);
      router.refresh();
    } catch {
      setErro("Não consegui falar com o servidor.");
    } finally {
      setRodando(false);
    }
  }

  return (
    <div className="border border-line px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">
          Compare com o que está no WhatsApp agora e atualize os tiques de entrega.
        </p>
        <Button size="sm" onClick={conferir} disabled={rodando}>
          {rodando ? "Conferindo…" : "Conferir com o WhatsApp"}
        </Button>
      </div>

      {erro ? (
        <div className="mt-3">
          <Alert variant="danger" title="A conferência falhou">
            {erro}
          </Alert>
        </div>
      ) : null}

      {r ? (
        <div className="mt-3 text-sm space-y-2">
          <p>
            {r.lidas} mensagens lidas{r.desde ? ` desde ${relativeDays(r.desde)}` : ""}
            {r.completo ? "" : " (parou antes de cobrir os 7 dias)"}.{" "}
            {r.statusAtualizados > 0
              ? `${r.statusAtualizados} tique(s) atualizado(s).`
              : "Nenhum tique novo."}
          </p>
          {r.faltando.length === 0 ? (
            <p className="text-muted">Toda conversa com telefone já está no Radar.</p>
          ) : (
            <div>
              <p className="font-medium">
                No WhatsApp e fora do Radar ({r.faltando.length}):
              </p>
              <ul className="mt-1 space-y-1">
                {r.faltando.map((c) => (
                  <li key={c.telefone} className="flex flex-wrap gap-x-2">
                    {c.leadId ? (
                      <Link href={`/derma-lux/leads/${c.leadId}`} className="underline">
                        {c.nome ?? c.telefone}
                      </Link>
                    ) : (
                      <span>{c.nome ?? c.telefone}</span>
                    )}
                    <span className="text-muted">
                      {c.nome ? `${c.telefone} · ` : ""}
                      {c.nossas} nossa(s), {c.deles} dele(s) · {relativeDays(c.ultima)}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted mt-1">
                Para trazê-las, use Sincronizar histórico na tela do Radar.
              </p>
            </div>
          )}
          {r.semIdentificacao.conversas > 0 ? (
            <p>
              {r.semIdentificacao.conversas} conversa(s) chegaram sem telefone (
              {r.semIdentificacao.mensagens} mensagens).{" "}
              <Link href="/derma-lux/leads/nao-identificadas" className="underline">
                Ver conversas não identificadas
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
