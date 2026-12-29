"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import {
  ALERTA_INSTAGRAM,
  ALERTA_WHATSAPP_NOVOS,
  contarNuncaAbordados,
  LIMITE_INSTAGRAM,
  LIMITE_WHATSAPP_NOVOS,
  MOTIVO_SAIDA_LABEL,
  MOTIVOS_MANUAIS,
  motivoFeito,
  SECAO_DICA,
  SECAO_LABEL,
  SECOES,
  totalLimite,
  type ContagemLimite,
  type FilaDoDia as Fila,
  type LeadAusente,
  type LimitesHoje,
  type MotivoManual,
  type NuncaAbordados,
  type MotivoSaida,
  type Secao,
  type TipoLimite,
} from "../../fila-do-dia";
import {
  ajustarSaudacao,
  estadoContato,
  leadDisplayName,
  respostaEfetiva,
  temWhatsApp,
} from "../../leads-shared";
import {
  envioSemConfirmacao,
  STATUS_ENVIO_EXPLICACAO,
  STATUS_ENVIO_ROTULO,
} from "@/lib/whatsapp/envio-tipos";
import { EnviarPeloRadar, type EnvioNaTela } from "./EnviarPeloRadar";
import { primeiroContatoWhatsApp } from "@/lib/leads/pitch-whatsapp";
import type { LeadInboxRow } from "../../leads-types";
import {
  gravarSaidasDaFila,
  montarFilaDoDiaAgora,
  desfazerTiradaDaFila,
  registrarForaDoApp,
  tirarDaFila,
} from "../../leads-actions";
import { marcarLeadAbertoDoRadar } from "./filtros-radar";

/**
 * Fila do dia, no topo do Radar. A lista vem pronta das 6h (`fila_do_dia`).
 *
 * O "feito" tem duas fontes. A gravada (`fila.saidas`, 0036) vale primeiro e
 * não volta atrás. A deduzida (`motivoFeito()`: mensagem nossa depois da
 * montagem, resposta dada, lead tirado do jogo) é gravada assim que aparece,
 * para que uma mudança posterior no lead não devolva o item à fila e o
 * contador não ande para trás.
 */
export function FilaDoDia({
  fila,
  rows,
  limites,
  leve = false,
}: {
  fila: Fila | null;
  rows: LeadInboxRow[];
  /** Directs, follows e WhatsApp novos de hoje, contados no banco (`contarLimitesHoje`). */
  limites?: LimitesHoje;
  /**
   * Página só da fila (#187, item 2): `rows` traz apenas os leads da fila, então
   * a contagem de nunca abordados (que precisa da base toda) não aparece, e o
   * link aponta de volta para o Radar completo.
   */
  leve?: boolean;
}) {
  const router = useRouter();
  const [montando, startMontar] = useTransition();
  const [erro, setErro] = useState<string | null>(null);
  // Saídas marcadas nesta visita, antes de a página recarregar do servidor.
  const [locais, setLocais] = useState<Record<string, MotivoSaida>>({});

  const porId = useMemo(() => new Map(rows.map((r) => [r.lead.id, r])), [rows]);
  // Declarado antes de `secoes`: o envio pelo Radar já conta como feito (#203).
  const [ultimoEnvio, setUltimoEnvio] = useState<Record<string, EnvioNaTela>>({});

  const secoes = useMemo(() => {
    if (!fila) return [];
    const gravadas = { ...(fila.saidas ?? {}), ...locais };
    return SECOES.map((secao) => {
      const itens = (fila.secoes[secao] ?? []).map((item) => {
        const row = porId.get(item.leadId);
        const gravada = gravadas[item.leadId] ?? null;
        const deduzida = gravada ? null : motivoFeito(row, secao, fila.gerada_em);
        // Envio pelo Radar depois da montagem conta na hora (#203): sem isto o
        // item só virava feito quando a mensagem voltava do WhatsApp e
        // atualizava a ficha, e o contador ficava atrás dos envios.
        const peloRadar =
          gravada || deduzida ? null : envioDepoisDaMontagem(ultimoEnvio[item.leadId], fila.gerada_em);
        const motivo = gravada ?? deduzida ?? peloRadar?.motivo ?? null;
        const ausente = row ? undefined : (fila.ausentes?.[item.leadId] ?? "nao_encontrado");
        return {
          ...item,
          secao,
          row,
          ausente,
          motivo,
          feito: motivo !== null,
          // Envio ainda sem confirmação conta na tela, mas só grava a saída
          // depois que a Evolution confirmar (pode falhar).
          aGravar: deduzida ?? (peloRadar?.confirmado ? peloRadar.motivo : null),
          geradaEm: fila.gerada_em,
        };
      });
      return { secao, itens, feitos: itens.filter((i) => i.feito).length };
    }).filter((s) => s.itens.length > 0);
  }, [fila, porId, locais, ultimoEnvio]);

  // Grava as saídas deduzidas que ainda não estão no banco. Uma vez por item:
  // se a gravação falhar (migração ausente), a tela segue com a dedução.
  const enviados = useRef(new Set<string>());
  useEffect(() => {
    const novos = secoes
      .flatMap((s) => s.itens)
      .filter((i) => i.aGravar && !enviados.current.has(i.leadId))
      .map((i) => ({ leadId: i.leadId, secao: i.secao, motivo: i.aGravar! }));
    if (novos.length === 0) return;
    for (const n of novos) enviados.current.add(n.leadId);
    void gravarSaidasDaFila(novos);
  }, [secoes]);

  const nunca = useMemo<NuncaAbordados | null>(
    () => (leve ? null : contarNuncaAbordados(rows)),
    [rows, leve],
  );

  // Último envio pelo Radar de cada lead, para a fila mostrar o status real
  // (o mesmo da Evolution). Envio sem confirmação de hoje faz uma conferência
  // dos tiques na Evolution ao abrir, uma vez.
  const carregarEnvios = useCallback(async (conferir: boolean) => {
    try {
      if (conferir) {
        await fetch("/api/whatsapp/envios", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ acao: "status" }),
        });
      }
      const res = await fetch("/api/whatsapp/envios", { cache: "no-store" });
      if (!res.ok) return [];
      const d = (await res.json()) as { envios?: (EnvioNaTela & { lead_id: string | null })[] };
      const mapa: Record<string, EnvioNaTela> = {};
      for (const e of d.envios ?? []) {
        if (e.lead_id && !mapa[e.lead_id]) mapa[e.lead_id] = e;
      }
      setUltimoEnvio(mapa);
      return d.envios ?? [];
    } catch {
      return [];
    }
  }, []);
  useEffect(() => {
    void (async () => {
      const envios = await carregarEnvios(false);
      const hoje = Date.now() - 24 * 60 * 60_000;
      if (
        envios.some(
          (e) =>
            ["enviando", "pendente", "enviada", "entregue"].includes(e.status) &&
            new Date(e.criado_em).getTime() > hoje,
        )
      ) {
        await carregarEnvios(true);
      }
    })();
  }, [carregarEnvios]);

  // Envio recente ainda sem confirmação: relê os status a cada 5 s por até
  // 3 min, para o selo "envio pendente" virar "enviada/entregue" sozinho
  // assim que o webhook da Evolution confirmar (e não induzir reenvio).
  const [acompanharDesde, setAcompanharDesde] = useState<number | null>(null);
  const envioAberto = Object.values(ultimoEnvio).some(
    (e) => envioSemConfirmacao(e) && Date.now() - new Date(e.criado_em).getTime() < 10 * 60_000,
  );
  useEffect(() => {
    if (envioAberto) setAcompanharDesde((d) => d ?? Date.now());
    else setAcompanharDesde(null);
  }, [envioAberto]);
  useEffect(() => {
    if (acompanharDesde === null || !envioAberto) return;
    if (Date.now() - acompanharDesde > 3 * 60_000) return;
    const t = window.setTimeout(() => void carregarEnvios(false), 5_000);
    return () => window.clearTimeout(t);
  }, [acompanharDesde, envioAberto, ultimoEnvio, carregarEnvios]);

  if (!fila) {
    return (
      <div className="mb-6 border border-line bg-paper p-4">
        <p className="font-display text-lg text-ink tracking-tight">Fila do dia</p>
        <p className="text-sm text-muted mt-1">
          A fila de hoje ainda não foi montada. Ela é montada sozinha às 6h.
        </p>
        <Button
          size="sm"
          className="mt-3"
          disabled={montando}
          onClick={() => {
            setErro(null);
            startMontar(async () => {
              const r = await montarFilaDoDiaAgora();
              if (!r.ok) setErro(r.error ?? "Não consegui montar a fila.");
              else router.refresh();
            });
          }}
        >
          {montando ? "Montando… (até 1 min)" : "Montar agora"}
        </Button>
        {erro ? <p className="text-sm text-accent font-medium mt-2">{erro}</p> : null}
        {limites ? <LimitesDoDia limites={limites} /> : null}
      </div>
    );
  }

  // Bloco só de leitura (#200, ideia 1): quem escreveu depois da montagem e
  // espera resposta nossa. A fila de hoje não muda (ela é montada uma vez).
  const secaoDe = new Map<string, Secao>();
  for (const s of secoes) for (const i of s.itens) secaoDe.set(i.leadId, s.secao);
  const responderamDepois = rows
    .filter((r) => esperaRespostaDesdeAMontagem(r, fila.gerada_em))
    .sort((a, b) =>
      String(b.lead.last_inbound_at ?? "").localeCompare(String(a.lead.last_inbound_at ?? "")),
    );

  const total = secoes.reduce((n, s) => n + s.itens.length, 0);
  const feitos = secoes.reduce((n, s) => n + s.feitos, 0);
  // A primeira seção com pendência abre sozinha: é por onde começar.
  const primeiraAberta = secoes.find((s) => s.feitos < s.itens.length)?.secao;

  return (
    <div className="mb-6 border border-line bg-paper p-4">
      <div className="flex items-baseline justify-between gap-2">
        <p className="font-display text-lg text-ink tracking-tight">
          Fila do dia
        </p>
        <p className="text-sm text-muted">
          {feitos} de {total} feitos
          {" · "}
          {leve ? (
            <Link href="/derma-lux/leads" className="underline text-ink">
              Radar completo
            </Link>
          ) : (
            <Link href="/derma-lux/leads/fila" className="underline text-ink">
              Abrir só a fila (mais leve)
            </Link>
          )}
        </p>
      </div>
      <div className="h-1 bg-line mt-2" aria-hidden>
        <div
          className="h-1 bg-ink transition-all"
          style={{ width: `${total ? Math.round((feitos / total) * 100) : 100}%` }}
        />
      </div>

      {limites ? <LimitesDoDia limites={limites} /> : null}

      {responderamDepois.length > 0 ? (
        <div className="mt-3 border border-accent/40 p-3">
          <p className="text-sm font-medium text-ink">
            Responderam depois da montagem ({responderamDepois.length})
          </p>
          <p className="text-xs text-muted mt-1">
            Escreveram depois das {horaSP(fila.gerada_em)} e esperam resposta. Só leitura: a fila
            do dia continua como foi montada.
          </p>
          <ul className="mt-2 space-y-1">
            {responderamDepois.map((r) => {
              const secao = secaoDe.get(r.lead.id);
              return (
                <li key={r.lead.id} className="text-sm flex items-baseline gap-2">
                  <Link
                    href={`/derma-lux/leads/${r.lead.id}`}
                    onClick={() => marcarLeadAbertoDoRadar(r.lead.id)}
                    className="truncate text-ink underline-offset-2 hover:underline"
                  >
                    {leadDisplayName(r.lead)}
                  </Link>
                  <span className="text-[10px] text-muted font-mono shrink-0">
                    #{r.lead.id.slice(0, 8)}
                  </span>
                  <span className="text-xs text-muted shrink-0">
                    respondeu {horaSP(r.lead.last_inbound_at!)}
                    {" · "}
                    {secao ? `na fila: ${SECAO_LABEL[secao]}` : "fora da fila"}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {total === 0 ? (
        <p className="text-sm text-muted mt-3">Nada na fila hoje.</p>
      ) : (
        <div className="mt-3 divide-y divide-line">
          {secoes.map(({ secao, itens, feitos: f }) => (
            <SecaoFila
              key={secao}
              secao={secao}
              itens={itens}
              feitos={f}
              aberta={secao === primeiraAberta}
              aoTirar={(leadId, motivo) => setLocais((m) => ({ ...m, [leadId]: motivo }))}
              aoDesfazer={(leadId) =>
                setLocais((m) => {
                  const { [leadId]: _, ...resto } = m;
                  return resto;
                })
              }
              ultimoEnvio={ultimoEnvio}
              aoEnviar={() => {
                void carregarEnvios(false);
                router.refresh();
              }}
            />
          ))}
        </div>
      )}

      {nunca ? (
      <p className="text-sm text-muted mt-3">
        Nunca abordados: {nunca.total}. Com WhatsApp confirmado {nunca.comWhatsApp}
        {" · "}só Instagram {nunca.soInstagram}
        {nunca.naoVerificados ? ` · número não verificado ${nunca.naoVerificados}` : ""}
        {" · "}sem canal {nunca.semCanal}
        {nunca.semCanal ? " (não entram na fila)" : ""}.
      </p>
      ) : null}

      {fila.locacoes_7d > 0 ? (
        <p className="text-sm text-muted mt-3">
          {fila.locacoes_7d}{" "}
          {fila.locacoes_7d === 1 ? "locação" : "locações"} nos próximos 7 dias:{" "}
          <Link href="/derma-lux/leads/janelas" className="underline text-ink">
            ver Janelas da rota
          </Link>
          .
        </p>
      ) : null}
    </div>
  );
}

/**
 * Os limites que o dono controlava na mão. Contatos novos no WhatsApp: risco
 * do chip. Directs e follows no Instagram: bloqueio da conta. Fica em destaque
 * a partir do alerta, e diz quando o limite chegou.
 *
 * Cada linha soma o que o app viu com o que foi feito fora dele (direto no
 * Instagram, em outro celular). "+1 fora do app" registra uma unidade e "−1"
 * desfaz a última (0037).
 */
const ROTULO_REGISTRO: Record<TipoLimite, string> = {
  direct: "direct",
  follow: "follow",
  whatsapp_novo: "WhatsApp novo",
};

function horaSP(iso: string): string {
  return new Date(iso).toLocaleTimeString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function LimitesDoDia({ limites }: { limites: LimitesHoje }) {
  const router = useRouter();
  const [pendente, start] = useTransition();
  const [erro, setErro] = useState<string | null>(null);

  const mudar = (tipo: TipoLimite, delta: 1 | -1) => {
    setErro(null);
    start(async () => {
      const r = await registrarForaDoApp(tipo, delta);
      if (!r.ok) setErro(r.error ?? "Não consegui registrar.");
      else router.refresh();
    });
  };

  const linha = (
    tipo: TipoLimite,
    rotulo: string,
    c: ContagemLimite,
    limite: number,
    alerta: number,
  ) => {
    const n = totalLimite(c);
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span
          className={cn(
            "whitespace-nowrap",
            n >= limite ? "text-accent font-medium" : n >= alerta ? "text-ink font-medium" : "text-muted",
          )}
        >
          {rotulo} {n} de {limite}
          {n >= limite ? ", limite atingido" : n >= alerta ? ", perto do limite" : ""}
        </span>
        {c.fora != null ? (
          <>
            <span className="text-xs text-muted whitespace-nowrap">
              ({c.app} no app, {c.fora} fora)
            </span>
            <button
              type="button"
              disabled={pendente}
              onClick={() => mudar(tipo, 1)}
              className="text-xs border border-line px-2 py-0.5 text-ink hover:border-ink disabled:opacity-50"
            >
              +1 fora do app
            </button>
            {c.fora > 0 ? (
              <button
                type="button"
                disabled={pendente}
                onClick={() => mudar(tipo, -1)}
                aria-label={`Desfazer um ${rotulo.toLowerCase()} feito fora do app`}
                className="text-xs border border-line px-2 py-0.5 text-muted hover:border-ink hover:text-ink disabled:opacity-50"
              >
                −1
              </button>
            ) : null}
          </>
        ) : null}
      </div>
    );
  };

  const f24 = limites.follow24h ? totalLimite(limites.follow24h) : null;
  const registros = limites.registrosFora ?? [];

  return (
    <div className="text-sm mt-3 space-y-1">
      {linha("whatsapp_novo", "WhatsApp novos hoje:", limites.whatsapp_novo, LIMITE_WHATSAPP_NOVOS, ALERTA_WHATSAPP_NOVOS)}
      {linha("direct", "Directs hoje:", limites.direct, LIMITE_INSTAGRAM, ALERTA_INSTAGRAM)}
      {linha("follow", "Follows hoje:", limites.follow, LIMITE_INSTAGRAM, ALERTA_INSTAGRAM)}
      {f24 !== null ? (
        // O limite do Instagram é uma janela móvel de 24 horas: os follows de
        // ontem à noite ainda contam hoje de manhã.
        <p
          className={cn(
            "text-xs",
            f24 >= LIMITE_INSTAGRAM ? "text-accent font-medium" : f24 >= ALERTA_INSTAGRAM ? "text-ink font-medium" : "text-muted",
          )}
        >
          Follows nas últimas 24 horas: {f24} de {LIMITE_INSTAGRAM}
          {f24 >= LIMITE_INSTAGRAM ? ", espere antes de seguir mais" : ""}
        </p>
      ) : null}
      {registros.length > 0 ? (
        <p className="text-xs text-muted">
          Fora do app hoje:{" "}
          {registros
            .map((r) => `${ROTULO_REGISTRO[r.tipo]} às ${horaSP(r.criado_em)}`)
            .join(" · ")}
        </p>
      ) : null}
      {erro ? <p className="text-accent font-medium">{erro}</p> : null}
    </div>
  );
}

const MOTIVO_MANUAL_LABEL: Record<MotivoManual, string> = {
  ja_chamei: "Já chamei por fora (outro celular, ligação)",
  robo: "Era resposta automática",
  duplicado: "Duplicado de outro lead",
  numero_errado: "Número errado",
  sem_canal: "Sem canal para chamar",
};

type ItemTela = {
  leadId: string;
  etapa?: string;
  secao: Secao;
  row?: LeadInboxRow;
  /** Sem `row`: o lead foi arquivado depois da montagem ou não existe. */
  ausente?: LeadAusente;
  motivo: MotivoSaida | null;
  feito: boolean;
  /** Quando a fila de hoje foi montada. */
  geradaEm: string;
};

function SecaoFila({
  secao,
  itens,
  feitos,
  aberta,
  aoTirar,
  aoDesfazer,
  ultimoEnvio,
  aoEnviar,
}: {
  secao: Secao;
  itens: ItemTela[];
  feitos: number;
  aberta: boolean;
  aoTirar: (leadId: string, motivo: MotivoSaida) => void;
  aoDesfazer: (leadId: string) => void;
  ultimoEnvio: Record<string, EnvioNaTela>;
  aoEnviar: () => void;
}) {
  const completa = feitos === itens.length;
  return (
    <details open={aberta} className="py-2 group">
      <summary className="flex items-baseline justify-between gap-2 cursor-pointer list-none">
        <span className={cn("text-sm font-medium", completa ? "text-muted" : "text-ink")}>
          {completa ? "✓ " : ""}
          {SECAO_LABEL[secao]}
        </span>
        <span className="text-sm text-muted shrink-0">
          {feitos}/{itens.length}
        </span>
      </summary>
      <p className="text-xs text-muted mt-1">{SECAO_DICA[secao]}</p>
      <ul className="mt-2 space-y-1">
        {itens.map((item) => (
          <ItemDaFila
            key={item.leadId}
            item={item}
            aoTirar={aoTirar}
            aoDesfazer={aoDesfazer}
            envio={ultimoEnvio[item.leadId] ?? null}
            aoEnviar={aoEnviar}
          />
        ))}
      </ul>
    </details>
  );
}

function ItemDaFila({
  item,
  aoTirar,
  aoDesfazer,
  envio,
  aoEnviar,
}: {
  item: ItemTela;
  aoTirar: (leadId: string, motivo: MotivoSaida) => void;
  aoDesfazer: (leadId: string) => void;
  envio: EnvioNaTela | null;
  aoEnviar: () => void;
}) {
  const router = useRouter();
  const [salvando, startSalvar] = useTransition();
  const [erro, setErro] = useState<string | null>(null);
  const [abrirEnvio, setAbrirEnvio] = useState(false);
  const [texto, setTexto] = useState("");
  const podeWhatsApp = Boolean(
    item.row?.lead.phone_e164 && item.row && temWhatsApp(item.row.lead) !== false,
  );
  const jaRespondeu = item.row ? respostaHumanaRegistrada(item.row, item.geradaEm) : false;
  // Item já feito (mensagem enviada) em que ele respondeu depois da montagem:
  // o aviso continua, senão a linha riscada esconde a resposta (#192).
  const respondeuDepois = item.row ? respondeuDepoisDaMontagem(item.row, item.geradaEm) : false;

  function alternarEnvio() {
    if (!abrirEnvio && !texto && item.row) {
      setTexto(mensagemSugerida(item.row, item.secao, item.geradaEm));
    }
    setAbrirEnvio((v) => !v);
  }

  // Toque errado no "Tirar da fila…" já marcou lead por engano (#203): a
  // escolha só vale depois de confirmar, e um toque manual pode ser desfeito.
  const [pedido, setPedido] = useState<MotivoManual | null>(null);
  const tiradaManual =
    item.feito && item.motivo != null && (MOTIVOS_MANUAIS as readonly string[]).includes(item.motivo);

  function desfazer() {
    setErro(null);
    startSalvar(async () => {
      const r = await desfazerTiradaDaFila({ leadId: item.leadId });
      if (!r.ok) {
        setErro(r.error ?? "Não consegui desfazer.");
        return;
      }
      aoDesfazer(item.leadId);
      router.refresh();
    });
  }

  function tirar(motivo: MotivoManual) {
    setPedido(null);
    setErro(null);
    startSalvar(async () => {
      const r = await tirarDaFila({ leadId: item.leadId, secao: item.secao, motivo });
      if (!r.ok) {
        setErro(r.error ?? "Não consegui tirar da fila.");
        return;
      }
      aoTirar(item.leadId, motivo);
      router.refresh();
    });
  }

  return (
    <li className="text-sm">
      <div className="flex items-baseline gap-2">
        <span className="w-4 shrink-0 text-muted" aria-hidden>
          {item.feito ? "✓" : "·"}
        </span>
        {item.row ? (
          <Link
            href={`/derma-lux/leads/${item.leadId}`}
            onClick={() => marcarLeadAbertoDoRadar(item.leadId)}
            className={cn(
              "truncate underline-offset-2 hover:underline",
              item.feito ? "text-muted line-through" : "text-ink",
            )}
          >
            {leadDisplayName(item.row.lead)}
          </Link>
        ) : item.ausente === "arquivado" ? (
          <span className="text-muted line-through truncate">Lead arquivado</span>
        ) : (
          <span className="text-accent font-medium truncate" role="alert">
            Erro: lead não encontrado na base
          </span>
        )}
        <span
          className="text-[10px] text-muted font-mono shrink-0"
          title={`ID do lead: ${item.leadId}`}
        >
          #{item.leadId.slice(0, 8)}
        </span>
        {jaRespondeu && (!item.feito || respondeuDepois) ? (
          <span
            className="text-xs text-accent font-medium shrink-0"
            title="Há resposta humana registrada na ficha. Leia a conversa antes de enviar qualquer texto."
          >
            {item.feito ? "respondeu depois do envio, leia a conversa" : "já respondeu, leia a conversa"}
          </span>
        ) : null}
        {envio ? (
          <span
            className={cn(
              "text-xs shrink-0",
              envioSemConfirmacao(envio) || envio.status === "falhou"
                ? "text-accent font-medium"
                : "text-muted",
            )}
            title={STATUS_ENVIO_EXPLICACAO[envio.status]}
          >
            {envioSemConfirmacao(envio)
              ? "envio pendente, confira antes de reenviar"
              : STATUS_ENVIO_ROTULO[envio.status]}
          </span>
        ) : null}
        {item.feito && item.motivo ? (
          <span className="text-xs text-muted shrink-0">{MOTIVO_SAIDA_LABEL[item.motivo]}</span>
        ) : item.etapa ? (
          <span className="text-xs text-muted shrink-0">{item.etapa}</span>
        ) : null}
        {!item.feito && item.row && podeWhatsApp ? (
          <button
            type="button"
            onClick={alternarEnvio}
            className="ml-auto shrink-0 text-xs text-ink border border-line px-1.5 py-0.5 hover:border-ink"
          >
            {abrirEnvio ? "Fechar" : "Enviar…"}
          </button>
        ) : null}
        {!item.feito && item.row ? (
          <select
            aria-label="Tirar da fila"
            disabled={salvando}
            value=""
            onChange={(e) => {
              const v = e.target.value as MotivoManual;
              if (v) setPedido(v);
            }}
            className={cn(
              "shrink-0 text-xs text-muted bg-transparent border border-line px-1 py-0.5 disabled:opacity-50",
              !podeWhatsApp && "ml-auto",
            )}
          >
            <option value="">{salvando ? "Salvando…" : "Tirar da fila…"}</option>
            {MOTIVOS_MANUAIS.map((m) => (
              <option key={m} value={m}>
                {MOTIVO_MANUAL_LABEL[m]}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      {pedido && !item.feito ? (
        <div className="ml-6 mt-1 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-ink">
            Tirar da fila como &ldquo;{MOTIVO_MANUAL_LABEL[pedido]}&rdquo;?
          </span>
          <button
            type="button"
            disabled={salvando}
            onClick={() => tirar(pedido)}
            className="border border-ink px-1.5 py-0.5 text-ink disabled:opacity-50"
          >
            {salvando ? "Salvando…" : "Confirmar"}
          </button>
          <button
            type="button"
            disabled={salvando}
            onClick={() => setPedido(null)}
            className="underline text-muted disabled:opacity-50"
          >
            Cancelar
          </button>
        </div>
      ) : null}
      {tiradaManual ? (
        <div className="ml-6 mt-1 text-xs">
          <button
            type="button"
            disabled={salvando}
            onClick={desfazer}
            className="underline text-muted disabled:opacity-50"
            title="Volta o item para a fila e tira a marca que este toque deixou no lead."
          >
            {salvando ? "Desfazendo…" : "Desfazer"}
          </button>
        </div>
      ) : null}
      {erro ? <p className="text-xs text-accent font-medium ml-6">{erro}</p> : null}
      {abrirEnvio && item.row ? (
        <div className="ml-6 mt-1">
          {jaRespondeu ? (
            <p className="text-xs text-accent font-medium mb-1" role="alert">
              Este lead já respondeu (resposta humana registrada na ficha). A fila não
              sugere texto aqui: leia a conversa na ficha antes de escrever.
            </p>
          ) : null}
          <textarea
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            rows={6}
            placeholder="Sem mensagem pronta para este lead. Escreva aqui ou abra a ficha para gerar."
            className="w-full px-2 py-1 text-base sm:text-sm bg-paper border border-line focus:border-ink focus:outline-none resize-y"
          />
          <EnviarPeloRadar
            leadId={item.leadId}
            texto={texto}
            compacto
            aoEnviar={aoEnviar}
          />
        </div>
      ) : null}
    </li>
  );
}

/**
 * Escreveu depois da montagem e a bola está conosco, com cara de gente: não
 * é robô da clínica, número errado nem marcado como resposta automática.
 */
function esperaRespostaDesdeAMontagem(row: LeadInboxRow, geradaEm: string): boolean {
  const { lead } = row;
  if (lead.archived || lead.is_group || lead.numero_errado_em) return false;
  if (lead.resposta_manual === "automatica" || row.respostaAutomatica) return false;
  if (!respondeuDepoisDaMontagem(row, geradaEm)) return false;
  return estadoContato(lead).estado === "devo_responder";
}

/**
 * Envio pelo Radar feito depois da montagem da fila e que não falhou: o item
 * já está feito (#203). `confirmado` quando a Evolution já deu o tique.
 */
function envioDepoisDaMontagem(
  envio: EnvioNaTela | undefined,
  geradaEm: string,
): { motivo: MotivoSaida; confirmado: boolean } | null {
  if (!envio || envio.status === "falhou") return null;
  if (new Date(envio.criado_em).getTime() <= new Date(geradaEm).getTime()) return null;
  return {
    motivo: "mensagem_enviada",
    confirmado: envio.status === "enviada" || envio.status === "entregue" || envio.status === "lida",
  };
}

/** A última mensagem dele chegou depois que a fila de hoje foi montada. */
function respondeuDepoisDaMontagem(row: LeadInboxRow, geradaEm: string): boolean {
  const { last_inbound_at } = row.lead;
  return (
    last_inbound_at != null && new Date(last_inbound_at).getTime() > new Date(geradaEm).getTime()
  );
}

/**
 * Já existe resposta humana registrada nesta conversa? Vale a marca do dono na
 * ficha ("Resposta humana", 0029) ou, sem marca, uma mensagem dele depois do
 * nosso último contato por fora que não parece robô da clínica. Serve para a
 * fila avisar antes de oferecer um texto que sairia por cima de uma conversa
 * já respondida (#187, item 4).
 */
function respostaHumanaRegistrada(row: LeadInboxRow, geradaEm: string): boolean {
  const { lead } = row;
  const temLocacao = Boolean(row.rentals?.ultima);
  // A mesma regra da ficha e dos chips (#192): marca do dono, ou ele falou
  // por último sem cara de robô.
  const tipo = respostaEfetiva(lead, row.respostaAutomatica === true, temLocacao);
  if (tipo === "humana") return true;
  if (lead.resposta_manual) return false;
  // Ele respondeu de gente e nós já respondemos de volta (#192). Na
  // fila só conta se a resposta dele veio depois da montagem: quem respondeu
  // dias atrás e está em "Retomar" precisa do texto de retomada, não do aviso.
  if (
    respondeuDepoisDaMontagem(row, geradaEm) &&
    respostaEfetiva(lead, row.respostaAutomatica === true, temLocacao, row.ultimaDeleHumana) ===
      "humana"
  ) {
    return true;
  }
  // Chamado por fora: a resposta dele pode ter vindo antes da nossa última
  // saída registrada, então compara com o "Já chamei por fora".
  if (!lead.contato_fora_em || !lead.last_inbound_at) return false;
  return (
    new Date(lead.last_inbound_at).getTime() > new Date(lead.contato_fora_em).getTime() &&
    !row.respostaAutomatica
  );
}

/**
 * O texto que a fila oferece para enviar. Primeiro contato no WhatsApp: a
 * apresentação por especialidade (regra do dono, sem IA). O resto: o
 * rascunho da IA, com a saudação ajustada à hora; sem rascunho, vazio (a
 * ficha gera).
 */
function mensagemSugerida(row: LeadInboxRow, secao: Secao, geradaEm: string): string {
  // Conversa já respondida: nada de texto pronto por cima dela.
  if (respostaHumanaRegistrada(row, geradaEm)) return "";
  if (secao === "primeiro_whatsapp") return primeiroContatoWhatsApp(row.lead);
  const rascunho = row.analysis?.draft_message ?? "";
  return rascunho ? ajustarSaudacao(rascunho) : "";
}
