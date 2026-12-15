"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { salvarMotivoDescarte } from "../../../leads-actions";

/** Os motivos mais comuns, um toque cada. O campo aceita qualquer outro. */
const MOTIVOS = [
  "Disse que não tem interesse",
  "Já tem o equipamento",
  "Não faz laser",
  "Fora da região da rota",
  "Pediu para não receber mensagem",
];

/**
 * Motivo do descarte (0035), mostrado quando a situação é "Descartado".
 * A regra do dono: descartar só com certeza de que não há interesse.
 */
export function MotivoDescarte({
  leadId,
  atual,
  onEscolher,
  onCancelar,
}: {
  leadId: string;
  atual: string | null;
  /**
   * Antes de descartar: o motivo escolhido vai junto com a situação, em vez
   * de ser gravado sozinho. Descartado só com motivo.
   */
  onEscolher?: (motivo: string) => void;
  onCancelar?: () => void;
}) {
  const router = useRouter();
  const [motivo, setMotivo] = useState(atual ?? "");
  const [retorno, setRetorno] = useState<string | null>(null);
  const [salvando, start] = useTransition();

  function salvar(valor: string) {
    setRetorno(null);
    if (onEscolher) {
      if (!valor.trim()) {
        setRetorno("Escolha ou escreva o motivo para descartar.");
        return;
      }
      setMotivo(valor);
      onEscolher(valor.trim());
      return;
    }
    start(async () => {
      const r = await salvarMotivoDescarte(leadId, valor);
      if (!r.ok) {
        setRetorno(r.error ?? "Não consegui salvar o motivo.");
        return;
      }
      setMotivo(valor);
      setRetorno("Motivo salvo.");
      router.refresh();
    });
  }

  return (
    <div className="mt-3">
      <p className="text-xs text-muted mb-1.5">
        {onEscolher
          ? "Por que descartar? Descarte só com certeza de que não há interesse. \u201cNo momento não\u201d fica na base."
          : "Motivo do descarte. Descarte só com certeza de que não há interesse."}
      </p>
      <div className="flex flex-wrap gap-1.5 mb-1.5">
        {MOTIVOS.map((m) => (
          <button
            key={m}
            type="button"
            disabled={salvando}
            onClick={() => salvar(m)}
            className={
              "px-2.5 py-1 text-xs border transition-colors disabled:opacity-50 " +
              (motivo === m
                ? "bg-ink text-paper border-ink"
                : "bg-paper text-ink border-line hover:border-ink")
            }
          >
            {m}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          salvar(motivo);
        }}
        className="flex gap-2"
      >
        {/* text-base no celular: abaixo de 16px o Safari dá zoom na página. */}
        <input
          value={motivo}
          onChange={(e) => setMotivo(e.target.value)}
          maxLength={300}
          placeholder="Outro motivo"
          className="flex-1 px-2 py-1 text-base sm:text-xs bg-paper border border-line focus:border-ink focus:outline-none"
        />
        <button
          type="submit"
          disabled={salvando}
          className="px-2.5 py-1 text-xs border border-ink text-ink hover:bg-ink hover:text-paper disabled:opacity-50"
        >
          {onEscolher ? "Descartar" : "Salvar"}
        </button>
        {onCancelar ? (
          <button
            type="button"
            onClick={onCancelar}
            className="px-2.5 py-1 text-xs text-muted underline"
          >
            cancelar
          </button>
        ) : null}
      </form>
      {retorno ? <p className="text-xs text-muted mt-1">{retorno}</p> : null}
    </div>
  );
}
