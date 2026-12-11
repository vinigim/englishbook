"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { marcarNumeroErrado } from "../../../leads-actions";

/**
 * "Número errado": o telefone é de outra pessoa (0035). Marcado, o lead conta
 * como sem WhatsApp, e a fila passa a sugerir o Instagram. O jeito de
 * resolver de vez é "Trocar telefone"; esta marca só impede que a próxima
 * mensagem vá de novo para quem não é o lead.
 */
export function NumeroErrado({
  leadId,
  marcadoEm,
}: {
  leadId: string;
  marcadoEm: string | null;
}) {
  const router = useRouter();
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, start] = useTransition();

  function alternar() {
    setErro(null);
    start(async () => {
      const r = await marcarNumeroErrado(leadId, !marcadoEm);
      if (!r.ok) {
        setErro(r.error ?? "Não consegui salvar.");
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="text-xs text-muted">
      {marcadoEm ? (
        <p className="text-accent font-medium">
          Número errado: este telefone é de outra pessoa.{" "}
          <button
            type="button"
            onClick={alternar}
            disabled={salvando}
            className="underline font-normal text-muted hover:text-ink disabled:opacity-50"
          >
            Desfazer
          </button>
        </p>
      ) : (
        <button
          type="button"
          onClick={alternar}
          disabled={salvando}
          className="underline hover:text-ink disabled:opacity-50"
        >
          Número errado
        </button>
      )}
      {erro ? <p className="text-accent mt-1">{erro}</p> : null}
    </div>
  );
}
