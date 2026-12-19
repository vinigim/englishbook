"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { marcarRetomada } from "../../../leads-actions";

const PRAZOS = [30, 60, 90];

function maisDias(dias: number): string {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  return d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

function dataBR(iso: string): string {
  return new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

/**
 * "No momento não": o lead continua na base, sem virar descartado, e sai do
 * pitch até a data de retomada (`snoozed_until`). Quando a data chega, ele
 * volta sozinho para a Fila do dia.
 */
export function RetomarDepois({
  leadId,
  atual,
}: {
  leadId: string;
  atual: string | null;
}) {
  const router = useRouter();
  const [data, setData] = useState(maisDias(60));
  const [aberto, setAberto] = useState(false);
  const [retorno, setRetorno] = useState<string | null>(null);
  const [salvando, start] = useTransition();
  const marcada = atual && new Date(atual) > new Date() ? atual : null;

  function salvar(valor: string | null) {
    setRetorno(null);
    start(async () => {
      const r = await marcarRetomada(leadId, valor);
      if (!r.ok) {
        setRetorno(r.error ?? "Não consegui salvar.");
        return;
      }
      setAberto(false);
      router.refresh();
    });
  }

  if (marcada) {
    return (
      <p className="text-xs text-muted mt-3">
        No momento não: retomar em {dataBR(marcada)}. Até lá não entra em pitch.{" "}
        <button
          type="button"
          disabled={salvando}
          onClick={() => salvar(null)}
          className="underline text-ink disabled:opacity-50"
        >
          Desfazer
        </button>
        {retorno ? <span className="block text-accent">{retorno}</span> : null}
      </p>
    );
  }

  if (!aberto) {
    return (
      <button
        type="button"
        onClick={() => setAberto(true)}
        className="mt-3 text-xs underline text-ink"
      >
        No momento não: marcar data de retomada
      </button>
    );
  }

  return (
    <div className="mt-3">
      <p className="text-xs text-muted mb-1.5">
        Fica na base, sem descartar, e volta para a fila nesta data.
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        {PRAZOS.map((d) => (
          <button
            key={d}
            type="button"
            onClick={() => setData(maisDias(d))}
            className={
              "px-2.5 py-1 text-xs border transition-colors " +
              (data === maisDias(d)
                ? "bg-ink text-paper border-ink"
                : "bg-paper text-ink border-line hover:border-ink")
            }
          >
            {d} dias
          </button>
        ))}
        {/* text-base no celular: abaixo de 16px o Safari dá zoom na página. */}
        <input
          type="date"
          value={data}
          min={maisDias(1)}
          onChange={(e) => setData(e.target.value)}
          className="px-2 py-1 text-base sm:text-xs bg-paper border border-line focus:border-ink focus:outline-none"
        />
        <button
          type="button"
          disabled={salvando || !data}
          onClick={() => salvar(data)}
          className="px-2.5 py-1 text-xs border border-ink text-ink hover:bg-ink hover:text-paper disabled:opacity-50"
        >
          Salvar
        </button>
        <button type="button" onClick={() => setAberto(false)} className="text-xs underline text-muted">
          Cancelar
        </button>
      </div>
      {retorno ? <p className="text-xs text-accent mt-1">{retorno}</p> : null}
    </div>
  );
}
