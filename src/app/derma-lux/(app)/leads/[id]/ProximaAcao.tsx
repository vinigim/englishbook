"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { salvarProximaAcao } from "../../../leads-actions";

/**
 * Próxima ação, responsável e observação curta do lead (0041). A data de
 * retomada fica logo abaixo ("No momento não"), no RetomarDepois.
 */
export function ProximaAcao({
  leadId,
  proximaAcao,
  responsavel,
  obs,
}: {
  leadId: string;
  proximaAcao: string | null;
  responsavel: string | null;
  obs: string | null;
}) {
  const router = useRouter();
  const [editando, setEditando] = useState(false);
  const [acao, setAcao] = useState(proximaAcao ?? "");
  const [quem, setQuem] = useState(responsavel ?? "");
  const [nota, setNota] = useState(obs ?? "");
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, start] = useTransition();

  function salvar() {
    setErro(null);
    start(async () => {
      const r = await salvarProximaAcao(leadId, { proximaAcao: acao, responsavel: quem, obs: nota });
      if (!r.ok) {
        setErro(r.error ?? "Não consegui salvar.");
        return;
      }
      setEditando(false);
      router.refresh();
    });
  }

  const campo =
    "w-full px-2 py-1 text-base sm:text-xs bg-paper border border-line focus:border-ink focus:outline-none";

  if (!editando) {
    const vazio = !proximaAcao && !responsavel && !obs;
    return (
      <div className="mt-3 text-xs">
        {vazio ? (
          <button type="button" onClick={() => setEditando(true)} className="underline text-ink">
            Anotar próxima ação
          </button>
        ) : (
          <div className="space-y-0.5">
            {proximaAcao ? (
              <p className="text-ink">
                Próxima ação: {proximaAcao}
                {responsavel ? ` · com ${responsavel}` : ""}
              </p>
            ) : responsavel ? (
              <p className="text-ink">Responsável: {responsavel}</p>
            ) : null}
            {obs ? <p className="text-muted">{obs}</p> : null}
            <button type="button" onClick={() => setEditando(true)} className="underline text-muted">
              editar
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mt-3 space-y-1.5">
      {/* text-base no celular: abaixo de 16px o Safari dá zoom na página. */}
      <input
        value={acao}
        onChange={(e) => setAcao(e.target.value)}
        maxLength={200}
        placeholder="Próxima ação (ex.: mandar proposta de 3 horas)"
        className={campo}
      />
      <input
        value={quem}
        onChange={(e) => setQuem(e.target.value)}
        maxLength={80}
        placeholder="Responsável"
        className={campo}
      />
      <textarea
        value={nota}
        onChange={(e) => setNota(e.target.value)}
        maxLength={280}
        rows={2}
        placeholder="Observação curta"
        className={campo}
      />
      <div className="flex gap-2">
        <button
          type="button"
          disabled={salvando}
          onClick={salvar}
          className="px-2.5 py-1 text-xs border border-ink text-ink hover:bg-ink hover:text-paper disabled:opacity-50"
        >
          Salvar
        </button>
        <button type="button" onClick={() => setEditando(false)} className="text-xs underline text-muted">
          Cancelar
        </button>
      </div>
      {erro ? <p className="text-xs text-accent">{erro}</p> : null}
    </div>
  );
}
