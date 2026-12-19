"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { validarDado } from "../../../leads-actions";

/** Aprovar ou rejeitar um celular ou @ de média confiança, num toque. */
export function ValidarDado({
  leadId,
  campo,
  atual = null,
}: {
  leadId: string;
  campo: "celular" | "instagram";
  atual?: "aprovado" | "rejeitado" | null;
}) {
  const router = useRouter();
  const [salvando, start] = useTransition();
  const [erro, setErro] = useState<string | null>(null);

  function decidir(decisao: "aprovado" | "rejeitado" | null) {
    setErro(null);
    start(async () => {
      const r = await validarDado(leadId, campo, decisao);
      if (!r.ok) setErro(r.error ?? "Não consegui salvar.");
      else router.refresh();
    });
  }

  if (atual) {
    return (
      <span className="text-xs text-muted">
        {atual === "aprovado" ? "✓ aprovado" : "rejeitado"}{" "}
        <button
          type="button"
          disabled={salvando}
          onClick={() => decidir(null)}
          className="underline text-ink disabled:opacity-50"
        >
          desfazer
        </button>
        {erro ? <span className="block text-accent">{erro}</span> : null}
      </span>
    );
  }

  return (
    <span className="flex items-center gap-1.5">
      <button
        type="button"
        disabled={salvando}
        onClick={() => decidir("aprovado")}
        className="px-2.5 py-1 text-xs border border-ink text-ink hover:bg-ink hover:text-paper disabled:opacity-50"
      >
        Aprovar
      </button>
      <button
        type="button"
        disabled={salvando}
        onClick={() => decidir("rejeitado")}
        className="px-2.5 py-1 text-xs border border-line text-muted hover:border-ink hover:text-ink disabled:opacity-50"
      >
        Rejeitar
      </button>
      {erro ? <span className="text-xs text-accent">{erro}</span> : null}
    </span>
  );
}
