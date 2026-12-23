"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import {
  envioSemConfirmacao,
  ORIGEM_ROTULO,
  STATUS_ENVIO_EXPLICACAO,
  STATUS_ENVIO_ROTULO,
  type EnvioRegistro,
  type OrigemEnvio,
} from "@/lib/whatsapp/envio-tipos";

/**
 * Botão de envio pelo WhatsApp do Radar (Evolution, pelo servidor).
 *
 * Quem envia é o servidor: depois do "Confirmar envio", a tela pode fechar.
 * Esta peça só pede o envio e mostra o que o servidor respondeu, inclusive
 * quando ele recusa (repetido, pendente, limite do dia).
 *
 * "Quem dispara" vai para o registro. A Muse usa o mesmo login do dono, então
 * se identifica aqui: abrir o Radar com ?agente=muse deixa "Muse" marcado
 * neste navegador.
 */

export type EnvioNaTela = Omit<EnvioRegistro, "chave" | "telefone">;

export type EstadoDoEnvio = {
  instalado: boolean;
  liberado?: boolean;
  ehTeste?: boolean;
  primeiroContato?: boolean;
  primeirosHoje?: { usados: number; limite: number };
  envios?: EnvioNaTela[];
};

type Resposta =
  | { resultado: "enviado"; envio: EnvioNaTela }
  | { resultado: "ja_enviado"; envio: EnvioNaTela }
  | { resultado: "pendente_bloqueado"; envio: EnvioNaTela }
  | { resultado: "limite"; usados: number; limite: number }
  | { resultado: "bloqueado"; motivo: string }
  | { resultado: "erro"; envio: EnvioNaTela | null; mensagem: string };

const CHAVE_ORIGEM = "radar-envio-origem";

export function lerOrigemSalva(): OrigemEnvio {
  if (typeof window === "undefined") return "manual";
  const daUrl = new URLSearchParams(window.location.search).get("agente");
  if (daUrl === "muse" || daUrl === "manual") {
    window.localStorage.setItem(CHAVE_ORIGEM, daUrl);
    return daUrl;
  }
  return window.localStorage.getItem(CHAVE_ORIGEM) === "muse" ? "muse" : "manual";
}

/** Mesmo critério do servidor, só para avisar antes do toque. */
function mesmoTexto(a: string, b: string): boolean {
  const n = (t: string) => t.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
  return n(a) === n(b);
}

export function dataHoraSP(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const STATUS_ABERTO = new Set(["enviando", "pendente", "enviada", "entregue"]);

export function EnviarPeloRadar({
  leadId,
  texto,
  aoMudarEstado,
  aoEnviar,
  compacto = false,
}: {
  leadId: string;
  texto: string;
  /** Avisa a ficha se o envio pelo Radar está disponível para este lead. */
  aoMudarEstado?: (e: EstadoDoEnvio) => void;
  aoEnviar?: () => void;
  compacto?: boolean;
}) {
  const [estado, setEstado] = useState<EstadoDoEnvio | null>(null);
  const [origem, setOrigem] = useState<OrigemEnvio>("manual");
  const [confirmando, setConfirmando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [conferindo, setConferindo] = useState(false);
  const [aviso, setAviso] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);
  const conferiuSozinho = useRef(false);
  const aoMudar = useRef(aoMudarEstado);
  aoMudar.current = aoMudarEstado;

  useEffect(() => setOrigem(lerOrigemSalva()), []);

  const carregar = useCallback(async (): Promise<EstadoDoEnvio | null> => {
    try {
      const res = await fetch(`/api/whatsapp/enviar?leadId=${leadId}`, { cache: "no-store" });
      if (!res.ok) return null;
      const e = (await res.json()) as EstadoDoEnvio;
      setEstado(e);
      aoMudar.current?.(e);
      return e;
    } catch {
      return null;
    }
  }, [leadId]);

  const conferirStatus = useCallback(async () => {
    setConferindo(true);
    try {
      await fetch("/api/whatsapp/envios", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ acao: "status", leadId }),
      });
    } catch {
      // A leitura abaixo mostra o que o banco tem.
    } finally {
      await carregar();
      setConferindo(false);
    }
  }, [carregar, leadId]);

  // Ao abrir: carrega e, se há envio recente sem status final, confere os
  // tiques na Evolution uma vez (o webhook dela não avisa entrega).
  useEffect(() => {
    void (async () => {
      const e = await carregar();
      const recente = Date.now() - 3 * 24 * 60 * 60_000;
      const aberto = (e?.envios ?? []).some(
        (x) => STATUS_ABERTO.has(x.status) && new Date(x.criado_em).getTime() > recente,
      );
      if (aberto && !conferiuSozinho.current) {
        conferiuSozinho.current = true;
        await conferirStatus();
      }
    })();
  }, [carregar, conferirStatus]);

  // Depois de um envio, o status anda pelo webhook (messages.update), não pela
  // tela. Enquanto houver envio recente sem confirmação, relê o estado a cada
  // 5 s por até 3 min, para o aviso "Envio pendente" sumir assim que a
  // Evolution confirmar, sem precisar recarregar a página e sem induzir reenvio.
  const [acompanharDesde, setAcompanharDesde] = useState<number | null>(null);
  const envioAberto = (estado?.envios ?? []).some(
    (x) =>
      envioSemConfirmacao(x) && Date.now() - new Date(x.criado_em).getTime() < 10 * 60_000,
  );
  useEffect(() => {
    if (!envioAberto) return;
    setAcompanharDesde((d) => d ?? Date.now());
  }, [envioAberto]);
  useEffect(() => {
    if (acompanharDesde === null) return;
    if (!envioAberto) {
      setAcompanharDesde(null);
      // O aviso de "pendente"/"já enviado" ficou velho: a confirmação chegou.
      setAviso((a) => (a?.tipo === "erro" && /pendente|sem confirmação/i.test(a.texto) ? null : a));
      return;
    }
    if (Date.now() - acompanharDesde > 3 * 60_000) return;
    const t = window.setTimeout(() => void carregar(), 5_000);
    return () => window.clearTimeout(t);
  }, [acompanharDesde, envioAberto, estado, carregar]);

  function escolherOrigem(o: OrigemEnvio) {
    setOrigem(o);
    window.localStorage.setItem(CHAVE_ORIGEM, o);
  }

  async function enviar() {
    setConfirmando(false);
    setEnviando(true);
    setAviso(null);
    try {
      const res = await fetch("/api/whatsapp/enviar", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ leadId, texto, origem }),
      });
      const r = (await res.json().catch(() => null)) as Resposta | { message?: string } | null;
      if (!r || !("resultado" in r)) {
        setAviso({
          tipo: "erro",
          texto:
            (r && "message" in r && r.message) ||
            "O servidor não respondeu. Confira a conversa antes de tentar de novo.",
        });
      } else if (r.resultado === "enviado") {
        setAviso({
          tipo: "ok",
          texto: `Enviado pelo servidor às ${dataHoraSP(r.envio.enviado_em ?? r.envio.criado_em)}. Pode fechar a tela; o status aparece abaixo.`,
        });
        aoEnviar?.();
      } else if (r.resultado === "ja_enviado") {
        setAviso({
          tipo: "erro",
          texto: `Já enviado: este mesmo texto saiu para este número em ${dataHoraSP(r.envio.criado_em)} (${STATUS_ENVIO_ROTULO[r.envio.status]}). Nada foi enviado de novo.${
            r.envio.status === "pendente" || r.envio.status === "enviada"
              ? " Ainda sem confirmação de entrega: confira a conversa antes de reenviar."
              : ""
          }`,
        });
      } else if (r.resultado === "pendente_bloqueado") {
        setAviso({
          tipo: "erro",
          texto: `Envio pendente, confira antes de reenviar: o mesmo texto de ${dataHoraSP(r.envio.criado_em)} está sem confirmação. Veja a conversa no WhatsApp e, se não chegou, libere o reenvio abaixo.`,
        });
      } else if (r.resultado === "limite") {
        setAviso({
          tipo: "erro",
          texto: `Limite do dia: já foram ${r.usados} primeiros contatos no WhatsApp hoje (limite ${r.limite}). Novos primeiros contatos ficam para amanhã, para não arriscar o número. Respostas em conversas que já existem continuam liberadas.`,
        });
      } else if (r.resultado === "bloqueado") {
        setAviso({ tipo: "erro", texto: r.motivo });
      } else {
        setAviso({ tipo: "erro", texto: r.mensagem });
      }
    } catch {
      setAviso({
        tipo: "erro",
        texto: "A resposta não chegou. Pode ter saído: confira a conversa antes de tentar de novo.",
      });
    } finally {
      setEnviando(false);
      await carregar();
    }
  }

  async function liberar(envio: EnvioNaTela) {
    const motivo = window.prompt(
      "Você conferiu a conversa no WhatsApp? Diga o que viu (ex.: \"não chegou, pode reenviar\").",
    );
    if (!motivo || motivo.trim().length < 3) return;
    const res = await fetch("/api/whatsapp/envios", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ acao: "liberar", envioId: envio.id, motivo: motivo.trim() }),
    });
    const r = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    setAviso(
      r?.ok
        ? { tipo: "ok", texto: "Reenvio liberado. O envio anterior continua no histórico." }
        : { tipo: "erro", texto: r?.error ?? "Não consegui liberar." },
    );
    await carregar();
  }

  if (!estado) {
    return <p className="text-xs text-muted mt-2">Carregando o envio pelo Radar…</p>;
  }
  if (!estado.instalado) {
    return (
      <p className="text-xs text-muted mt-2">
        Envio pelo Radar ainda não instalado (falta rodar a migração 0043).
      </p>
    );
  }

  const envios = estado.envios ?? [];
  const pendentes = envios.filter(envioSemConfirmacao);
  const pendenteIgual = pendentes.find((e) => mesmoTexto(e.texto, texto));
  const disponivel = estado.liberado || estado.ehTeste;
  const primeiros = estado.primeirosHoje;
  const noLimite =
    estado.primeiroContato && primeiros ? primeiros.usados >= primeiros.limite : false;
  const podeEnviar = disponivel && texto.trim() && !pendenteIgual && !noLimite && !enviando;

  return (
    <div className={cn("mt-3 border border-line p-3 space-y-2", compacto && "p-2")}>
      <div className="flex flex-wrap items-center gap-2">
        {confirmando ? (
          <>
            <Button size="sm" onClick={() => void enviar()} disabled={!podeEnviar}>
              Confirmar envio
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmando(false)}>
              Cancelar
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            loading={enviando}
            disabled={!podeEnviar}
            onClick={() => setConfirmando(true)}
          >
            Enviar pelo WhatsApp
          </Button>
        )}
        <label className="text-xs text-muted flex items-center gap-1">
          Quem dispara:
          <select
            value={origem}
            onChange={(e) => escolherOrigem(e.target.value as OrigemEnvio)}
            className="text-xs bg-transparent border border-line px-1 py-0.5"
          >
            <option value="manual">Eu (manual)</option>
            <option value="muse">Muse</option>
          </select>
        </label>
      </div>

      {confirmando ? (
        <p className="text-xs text-muted">
          O servidor envia esta mensagem pelo WhatsApp da Lux (Evolution){" "}
          {estado.ehTeste ? "para o número de teste" : "para este lead"}. Confira o texto acima.
        </p>
      ) : null}

      {!disponivel ? (
        <p className="text-xs text-muted">
          O envio a leads ainda não foi liberado: por enquanto só números de teste recebem.
        </p>
      ) : null}

      {estado.primeiroContato && primeiros ? (
        <p className={cn("text-xs", noLimite ? "text-accent font-medium" : "text-muted")}>
          Primeiro contato. Primeiros contatos no WhatsApp hoje: {primeiros.usados} de{" "}
          {primeiros.limite}
          {noLimite
            ? ". Limite atingido: novos primeiros contatos ficam para amanhã, para não arriscar o número."
            : "."}
        </p>
      ) : null}

      {pendentes.length > 0 ? (
        <div className="text-xs text-accent font-medium" role="alert">
          {pendentes.map((e) => (
            <p key={e.id}>
              Envio pendente, confira antes de reenviar ({dataHoraSP(e.criado_em)}
              {e.erro ? `: ${e.erro}` : ""}).{" "}
              <button type="button" className="underline" onClick={() => void liberar(e)}>
                Conferi na conversa, liberar reenvio
              </button>
            </p>
          ))}
        </div>
      ) : null}

      {aviso ? (
        <p
          className={cn("text-xs", aviso.tipo === "erro" ? "text-accent font-medium" : "text-ink")}
          role={aviso.tipo === "erro" ? "alert" : undefined}
        >
          {aviso.texto}
        </p>
      ) : null}

      {envios.length > 0 ? (
        <div className="text-xs text-muted">
          <div className="flex items-center gap-2">
            <span>Envios pelo Radar:</span>
            <button
              type="button"
              className="underline disabled:opacity-50"
              disabled={conferindo}
              onClick={() => void conferirStatus()}
            >
              {conferindo ? "Conferindo…" : "Atualizar status"}
            </button>
          </div>
          <ul className="mt-1 space-y-0.5">
            {envios.slice(0, compacto ? 2 : 5).map((e) => (
              <li key={e.id} title={STATUS_ENVIO_EXPLICACAO[e.status]}>
                {dataHoraSP(e.criado_em)} · <strong className="text-ink">{STATUS_ENVIO_ROTULO[e.status]}</strong>
                {" · "}
                {ORIGEM_ROTULO[e.origem]}
                {e.tipo === "primeiro_contato" ? " · primeiro contato" : e.tipo === "teste" ? " · teste" : ""}
                {e.liberado_em ? " · reenvio liberado" : ""}
                {e.status === "falhou" && e.erro ? ` · ${e.erro}` : ""}
                {compacto ? null : (
                  <span className="block truncate text-muted/80">{e.texto.slice(0, 90)}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
