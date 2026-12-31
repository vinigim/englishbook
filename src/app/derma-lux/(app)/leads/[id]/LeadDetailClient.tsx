"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardTitle } from "@/components/ui/Card";
import {
  ACTION_LABEL,
  EFFECTIVE_TEMPERATURES,
  isConfirmada,
  LEAD_STATUSES,
  LEAD_STATUS_LABEL,
  type LeadStatus,
  OBJECTION_LABEL,
  STAGE_LABEL,
  TEMPERATURE_LABEL,
  type EffectiveTemperature,
  type Objection,
} from "@/lib/leads/taxonomy";
import { estimateCostUsd, type TokenUsage } from "@/lib/ai/cost";
import {
  DRAFT_MODELS,
  DRAFT_MODEL_LABEL,
  DRAFT_MODEL_NOTE,
  type DraftModel,
} from "@/lib/ai/models";
import {
  instagramDirectUrl,
  instagramProfileUrl,
} from "@/lib/leads/instagram";
import {
  apresentacaoInstagram,
  tratamentoDoMedico,
} from "@/lib/leads/apresentacao";
import { copiarNaHora } from "@/lib/copiar";
import { cn } from "@/lib/utils";
import { STATUS_ROTULO } from "@/lib/whatsapp/status";
import { toWhatsAppNumber } from "../../../shared";
import {
  ajustarSaudacao,
  ehFixoBR,
  ehReacao,
  estadoContato,
  extraFields,
  formatPhoneBR,
  instagramDoLead,
  leadDisplayName,
  relativeDays,
  respostaEfetiva,
  situacaoEfetiva,
  TIPO_RESPOSTA_LABEL,
  temWhatsApp,
  temperaturaEfetiva,
} from "../../../leads-shared";
import {
  marcarContatoFora,
  marcarInstagramEnviado,
  marcarDmInstagramBloqueada,
  marcarSeguidoInstagram,
  marcarTipoResposta,
  registerDraftCopied,
  reanalyzeLead,
  updateLeadNotes,
  updateLeadStatus,
  removerInstagram,
  updateLeadTemperature,
  verificarWhatsApp,
} from "../../../leads-actions";
import {
  TIPOS_RESPOSTA,
  type LeadDetail,
  type TipoResposta,
  type WaMessage,
} from "../../../leads-types";
import { pareceRespostaAutomatica } from "@/lib/leads/resposta-automatica";
import { chamadoHoje, mensagemJaEnviada } from "@/lib/leads/contato-hoje";
import { BuscarInstagram } from "./BuscarInstagram";
import { CidadeEspecialidade } from "./CidadeEspecialidade";
import { OrigemDosDados } from "./OrigemDosDados";
import { InstagramNaoEncontrado } from "./InstagramNaoEncontrado";
import { EnviarPeloRadar, type EstadoDoEnvio } from "../EnviarPeloRadar";
import { primeiroContatoWhatsApp } from "@/lib/leads/pitch-whatsapp";
import { TrocarTelefone } from "./TrocarTelefone";
import { JuntarLead } from "./JuntarLead";
import { NumeroErrado } from "./NumeroErrado";
import { MotivoDescarte } from "./MotivoDescarte";
import { RetomarDepois } from "./RetomarDepois";
import { ProximaAcao } from "./ProximaAcao";
import { linkDoPerfil, origemDoPerfil } from "@/lib/leads/troca-telefone";
import { urlDoRadar } from "../filtros-radar";
import { emNegociacaoQuente } from "../../../fila-do-dia";

const TEMPERATURE_VARIANT: Record<
  EffectiveTemperature,
  "danger" | "info" | "neutral"
> = {
  quente: "danger",
  morno: "info",
  frio: "neutral",
  quente_confirmado: "danger",
  frio_confirmado: "neutral",
};

const MEDIA_LABEL: Record<string, string> = {
  image: "🖼️ imagem",
  audio: "🎤 áudio",
  video: "🎬 vídeo",
  document: "📄 documento",
  sticker: "🙂 figurinha",
  location: "📍 localização",
  contact: "👤 contato",
  other: "anexo",
};

/**
 * Onde o retorno de uma ação aparece.
 *
 * Os botões desta tela ficam a mais de uma tela de rolagem do topo. Enquanto o
 * aviso era renderizado lá em cima, no celular o clique parecia não fazer nada:
 * a resposta existia — inclusive "a IA não escreveu mensagem" —, só que fora
 * da vista. Agora cada aviso nasce ao lado do botão que o provocou.
 */
type Onde = "analise" | "mensagem";
type Feedback = { onde: Onde; tipo: "erro" | "info"; texto: string };

/** O padrão da redação. Igual ao do servidor — aqui é só o valor inicial. */
const MODELO_PADRAO: DraftModel = "claude-sonnet-5-6";

export function LeadDetailClient({
  detail,
  tokenProfile,
}: {
  detail: LeadDetail;
  /** Média de tokens de uma análise com rascunho. Nulo = sem histórico ainda. */
  tokenProfile: TokenUsage | null;
}) {
  const { messages, analysis, rentals } = detail;
  // Resposta da consulta automática do WhatsApp, mostrada sem recarregar a
  // página (ver `verificar`). Vale só para o número consultado: se o telefone
  // for trocado, a ficha volta a ler o que vem do servidor.
  const [whatsappAgora, setWhatsappAgora] = useState<{
    numero: string;
    existe: boolean;
    em: string;
  } | null>(null);
  const lead =
    whatsappAgora && whatsappAgora.numero === detail.lead.phone_e164
      ? {
          ...detail.lead,
          whatsapp_existe: whatsappAgora.existe,
          whatsapp_verificado_em: whatsappAgora.em,
        }
      : detail.lead;
  // A escolha vale por clique e não é gravada em lugar nenhum: assim não
  // existe jeito de ela ficar esquecida ligada no modelo caro.
  const [modelo, setModelo] = useState<DraftModel>(MODELO_PADRAO);
  // Instruções do dono para a IA. Ao contrário do modelo, ficam gravadas no
  // lead: toda análise dele passa a lê-las, inclusive a do lote.
  const [notas, setNotas] = useState(lead.notes ?? "");
  const notasAlteradas = notas.trim() !== (lead.notes ?? "").trim();

  // Fechar ou recarregar a aba com instruções não salvas pede confirmação.
  useEffect(() => {
    if (!notasAlteradas) return;
    const avisar = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", avisar);
    return () => window.removeEventListener("beforeunload", avisar);
  }, [notasAlteradas]);
  // Mesma normalização que alimenta a IA, para a tela mostrar exatamente o que
  // o modelo leu — nem mais, nem menos.
  const extras = extraFields(lead.extra);
  const router = useRouter();

  // Análise desatualizada (mensagem nova na conversa desde a última análise):
  // ao abrir a ficha, a triagem roda sozinha uma vez, sem forçar rascunho
  // (mensagem só para quente/morno, como no lote). Antes ficava só o selo
  // "análise desatualizada" e a análise antiga na tela (#192).
  const [atualizandoAnalise, setAtualizandoAnalise] = useState(false);
  const reanalisouSozinho = useRef<string | null>(null);
  useEffect(() => {
    if (!lead.needs_analysis || reanalisouSozinho.current === lead.id) return;
    reanalisouSozinho.current = lead.id;
    setAtualizandoAnalise(true);
    void (async () => {
      try {
        const r = await reanalyzeLead(lead.id, { force: false, gerarRascunho: false });
        if (r.ok) router.refresh();
      } catch {
        // Sem IA ou falha de rede: fica o selo e o botão de analisar à mão.
      } finally {
        setAtualizandoAnalise(false);
      }
    })();
  }, [lead.id, lead.needs_analysis, router]);
  const [pendente, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const temperatura = temperaturaEfetiva(lead, analysis);
  // As locações já vêm ordenadas da mais recente para a mais antiga, então a
  // primeira é a última que aconteceu — é só disso que a derivação precisa.
  const agenda = rentals.length > 0 ? { ultima: rentals[0].date } : null;
  const situacao = situacaoEfetiva(lead, agenda);
  // A mesma regra dos chips do radar, sobre a última mensagem da conversa
  // (as mensagens vêm em ordem cronológica).
  const ultimaMensagem = messages.length > 0 ? messages[messages.length - 1] : null;
  // A última mensagem DELE, que pode vir antes da nossa última: quando ele
  // respondeu e nós já respondemos, a resposta dele também conta (#192).
  const ultimaDele = [...messages].reverse().find((m) => m.direction === "in") ?? null;
  const tipoResposta = respostaEfetiva(
    lead,
    ultimaMensagem?.direction === "in" &&
      pareceRespostaAutomatica(ultimaMensagem.body),
    rentals.length > 0,
    ultimaDele ? !pareceRespostaAutomatica(ultimaDele.body) : undefined,
  );
  // A saudação é ajustada à hora de agora: o rascunho pode ter sido escrito de
  // tarde e ser enviado de manhã.
  //
  // Lead nunca abordado começa com a apresentação por especialidade (regra
  // do dono, sem IA): o rascunho da IA para primeiro contato não traz a
  // tabela de blocos. A mensagem da IA continua a um toque, no botão.
  const nuncaAbordado = estadoContato(lead).estado === "nunca_abordado";
  const apresentacao = primeiroContatoWhatsApp(lead);
  // Rascunho da IA igual (ou quase) a uma mensagem nossa já enviada não vira
  // "próxima mensagem" (#187): a caixa começa vazia, com aviso e botão para
  // gerar outra.
  const rascunhoRepetido = analysis?.draft_message
    ? mensagemJaEnviada(analysis.draft_message, messages)
    : null;
  const rascunhoInicial = () =>
    nuncaAbordado
      ? apresentacao
      : rascunhoRepetido
        ? ""
        : ajustarSaudacao(analysis?.draft_message ?? "");
  const [rascunho, setRascunho] = useState(rascunhoInicial);
  // Avisos contra mandar duas vezes. Só avisam: o envio continua com o dono.
  const jaChamadoHoje = chamadoHoje(lead);
  const repetida = mensagemJaEnviada(rascunho, messages);

  /**
   * Marca a temperatura à mão, ou devolve o lead para a leitura da IA.
   *
   * Não mexe na análise: o que o modelo concluiu continua gravado e visível,
   * para a divergência ficar à vista em vez de sumir.
   */
  /**
   * Marca a situação à mão, ou devolve o lead para a derivação da agenda.
   *
   * Nulo não significa "novo": significa "deduza do fato". Quem alugou há
   * pouco volta a ser cliente sozinho.
   */
  /**
   * Roda uma ação e SEMPRE deixa um retorno na tela, ao lado do botão clicado.
   *
   * O try/catch não é decorativo. Sem ele, uma Server Action que estoura — a
   * função da Vercel cortada por tempo no meio de uma redação, a rede caindo no
   * meio — rejeitava dentro do `startTransition` sem ninguém escutando: o
   * spinner sumia, nada mudava na tela, e não havia como distinguir isso de um
   * botão quebrado.
   */
  function executar(onde: Onde, acao: () => Promise<Feedback | null>) {
    setFeedback(null);
    startTransition(async () => {
      try {
        const f = await acao();
        if (f) setFeedback(f);
      } catch (err) {
        setFeedback({
          onde,
          tipo: "erro",
          texto:
            err instanceof Error && err.message
              ? `Falhou: ${err.message}`
              : "A resposta não chegou. Se a IA estava escrevendo, pode ter passado do tempo limite do servidor — tente de novo.",
        });
      }
    });
  }

  /**
   * Quanto uma reanálise com rascunho deve custar neste modelo.
   *
   * Em dólares, e não em dólares por milhão de tokens: ninguém decide nada com
   * o preço de tabela. Sem histórico ainda, cai para o preço por milhão em vez
   * de inventar uma média.
   */
  function custoEstimado(m: DraftModel): string {
    if (!tokenProfile) return "preço ainda sem histórico";
    const usd = estimateCostUsd(m, tokenProfile);
    // Meio centavo virando "US$ 0,01" esconde a diferença de 5x entre os
    // modelos, que é justamente o que a escolha precisa mostrar.
    return `~US$ ${usd.toFixed(4)}`;
  }

  /** O aviso da última ação, renderizado só no cartão que a disparou. */
  function aviso(onde: Onde) {
    if (!feedback || feedback.onde !== onde) return null;
    return (
      <Alert
        variant={feedback.tipo === "erro" ? "danger" : "info"}
        className="mt-3"
      >
        {feedback.texto}
      </Alert>
    );
  }

  // "Descartado" não grava no toque: abre a escolha do motivo primeiro.
  const [descartando, setDescartando] = useState(false);

  function marcarSituacao(valor: LeadStatus | null, motivo?: string) {
    if (valor === "descartado" && motivo === undefined && !lead.motivo_descarte) {
      setDescartando(true);
      return;
    }
    setDescartando(false);
    executar("analise", async () => {
      const r = await updateLeadStatus(lead.id, valor, motivo);
      if (!r.ok) {
        return {
          onde: "analise",
          tipo: "erro",
          texto: r.error ?? "Não consegui salvar a situação.",
        };
      }
      router.refresh();
      return {
        onde: "analise",
        tipo: "info",
        texto:
          valor === null
            ? "Voltou a seguir a agenda."
            : `Marcado como ${LEAD_STATUS_LABEL[valor]}.`,
      };
    });
  }

  function marcarResposta(valor: TipoResposta | null) {
    executar("analise", async () => {
      const r = await marcarTipoResposta(lead.id, valor);
      if (!r.ok) {
        return {
          onde: "analise",
          tipo: "erro",
          texto: r.error ?? "Não consegui salvar o tipo de resposta.",
        };
      }
      router.refresh();
      return {
        onde: "analise",
        tipo: "info",
        texto:
          valor === null
            ? "Voltou a seguir a regra automática."
            : `Marcado como ${TIPO_RESPOSTA_LABEL[valor]}.`,
      };
    });
  }

  function marcarTemperatura(valor: EffectiveTemperature | null) {
    executar("analise", async () => {
      const r = await updateLeadTemperature(lead.id, valor);
      if (!r.ok) {
        return {
          onde: "analise",
          tipo: "erro",
          texto: r.error ?? "Não consegui salvar a temperatura.",
        };
      }
      router.refresh();
      return {
        onde: "analise",
        tipo: "info",
        texto:
          valor === null
            ? "Voltou a seguir a leitura da IA."
            : `Marcado como ${TEMPERATURE_LABEL[valor]}.`,
      };
    });
  }
  const [copiado, setCopiado] = useState(false);

  // O inicializador do useState roda uma vez só, na montagem. Depois de
  // router.refresh() a análise nova chega por props, mas o textarea ficaria
  // preso no valor antigo — na prática, uma mensagem recém-escrita pela IA
  // nunca apareceria na tela. Resetar comparando o id da análise durante o
  // render é o padrão do React para isso, e dispensa um efeito.
  const [analiseVista, setAnaliseVista] = useState(analysis?.id ?? null);
  if ((analysis?.id ?? null) !== analiseVista) {
    setAnaliseVista(analysis?.id ?? null);
    setRascunho(
      nuncaAbordado && !analysis?.draft_message
        ? apresentacao
        : rascunhoRepetido
          ? ""
          : ajustarSaudacao(analysis?.draft_message ?? ""),
    );
  }

  const numero = toWhatsAppNumber(lead.phone_e164);
  // Envio pelo servidor (Evolution). Disponível = instalado e liberado (ou
  // número de teste): aí o "Abrir no WhatsApp" sai de cena, porque abrir o
  // WhatsApp Web era exatamente o que derrubava a sessão.
  const [envioRadar, setEnvioRadar] = useState<EstadoDoEnvio | null>(null);
  const radarDisponivel = Boolean(
    envioRadar?.instalado && (envioRadar.liberado || envioRadar.ehTeste),
  );
  const linkWhatsApp =
    numero && rascunho.trim()
      ? `https://wa.me/${numero}?text=${encodeURIComponent(rascunho)}`
      : numero
        ? `https://wa.me/${numero}`
        : null;

  /**
   * O número pode ou não ter WhatsApp, e o aplicativo só conta depois do
   * toque ("isn't on WhatsApp"). Então a ficha pergunta sozinha ao abrir, uma
   * vez por número — a resposta fica gravada e as próximas aberturas não
   * consultam de novo. Vale para celular também: começou só com fixo, mas
   * celular antigo ou de recepção sem WhatsApp aparece com frequência.
   */
  const fixo = ehFixoBR(lead.phone_e164);
  const tipoTelefone = fixo ? "fixo" : "celular";
  const whatsapp = temWhatsApp(lead);
  const [verificando, setVerificando] = useState(false);
  const [erroWhatsApp, setErroWhatsApp] = useState<string | null>(null);
  const autoVerificado = useRef(false);

  /**
   * `automatica`: a consulta que a ficha faz sozinha ao abrir. Ela não
   * recarrega nada — nem esta página, nem o radar —, porque qualquer recarga
   * aqui fazia o Next descartar a lista do radar guardada na memória, e o
   * "← Voltar ao radar" ficava lento e pulava de lugar. A resposta entra na
   * tela pelo estado local.
   */
  async function verificar(automatica = false) {
    setVerificando(true);
    setErroWhatsApp(null);
    try {
      const numero = lead.phone_e164;
      const r = await verificarWhatsApp({ id: lead.id, silenciosa: automatica });
      if (!r.ok) setErroWhatsApp(r.error ?? "Não consegui verificar.");
      else if (automatica && numero && typeof r.existe === "boolean") {
        setWhatsappAgora({ numero, existe: r.existe, em: new Date().toISOString() });
      } else router.refresh();
    } catch {
      setErroWhatsApp("A resposta não chegou. Tente de novo.");
    } finally {
      setVerificando(false);
    }
  }

  useEffect(() => {
    if (!lead.phone_e164 || whatsapp !== null || autoVerificado.current) return;
    autoVerificado.current = true;
    void verificar(true);
    // Só na montagem: a nova resposta chega por props, e o ref impede uma
    // segunda consulta automática se ela falhar.
  }, [lead.phone_e164, whatsapp]);

  // O ig.me não aceita texto na URL como o wa.me. Então o texto vai pela
  // área de transferência, copiado no mesmo toque que abre o direct — é o que
  // mais perto chega de "abrir já com a mensagem pronta".
  const instagram = instagramDoLead(lead);
  const [trocarInstagram, setTrocarInstagram] = useState(false);
  const [removendoArroba, iniciarRemocao] = useTransition();

  function removerArroba() {
    if (!instagram) return;
    if (
      !window.confirm(
        `Remover @${instagram} deste lead? O WhatsApp continua valendo, e a fila para de sugerir o direct.`,
      )
    ) {
      return;
    }
    iniciarRemocao(async () => {
      const r = await removerInstagram(lead.id);
      if (!r.ok) {
        window.alert(r.error ?? "Não consegui remover o @.");
        return;
      }
      setTrocarInstagram(false);
      router.refresh();
    });
  }

  const contato = estadoContato(lead);
  const tratamento = tratamentoDoMedico(lead.sheet_name, lead.display_name);

  /**
   * Copia a mensagem da caixa (o rascunho da IA, com as edições do dono) e,
   * com a caixa vazia, a apresentação fixa. Escolha do dono: a mensagem da
   * IA, quando existe, serve também para o direct.
   *
   * Só registra a cópia do rascunho quando foi ele que saiu: contar a
   * apresentação fixa estragaria a medida de quanto as mensagens da IA são
   * usadas.
   */
  function aoAbrirInstagram() {
    // A apresentação do WhatsApp (com tabela) não vai para o direct: lá vale
    // a apresentação do Instagram, como antes.
    const usaRascunho = Boolean(rascunho.trim()) && rascunho !== apresentacao;
    const texto = usaRascunho ? rascunho : apresentacaoInstagram(tratamento);
    if (usaRascunho && analysis) {
      void registerDraftCopied(lead.id, analysis.id, rascunho);
    }
    // Primeiro a cópia síncrona. No iPhone, o link leva direto para o app do
    // Instagram e a página vai para o fundo antes de a Clipboard API (que é
    // assíncrona) terminar — a cópia falhava calada e o direct abria sem nada
    // para colar. A síncrona acaba antes de o toque seguir o link.
    if (copiarNaHora(texto)) return;
    // Reserva, sem await: segurar aqui adiaria a navegação.
    void navigator.clipboard.writeText(texto).catch(() => {
      setFeedback({
        onde: "mensagem",
        tipo: "erro",
        texto:
          "O navegador bloqueou a cópia da mensagem. Volte e toque de novo em \"Abrir no Instagram\".",
      });
    });
  }

  /**
   * Registra que a mensagem saiu pelo direct.
   *
   * O clique em "Abrir no Instagram" NÃO marca sozinho de propósito: abrir não
   * é enviar, e um lead marcado por engano é pior do que um não marcado — ele
   * sai da fila sem nunca ter recebido nada.
   */
  function marcarEnviado(enviado: boolean) {
    executar("mensagem", async () => {
      const r = await marcarInstagramEnviado(lead.id, enviado);
      if (!r.ok) {
        return {
          onde: "mensagem",
          tipo: "erro",
          texto: r.error ?? "Não consegui salvar a marcação.",
        };
      }
      // Marcar como enviado encerra o trabalho neste lead: volta direto ao
      // radar, com os filtros de antes, para seguir para o próximo. Se o
      // follow ainda não está marcado, fica aqui para marcar também: sair
      // direto foi o que deixou um follow feito sem registro.
      if (enviado && lead.instagram_seguido_em) {
        router.push(urlDoRadar());
        return null;
      }
      router.refresh();
      return {
        onde: "mensagem",
        tipo: "info",
        texto: enviado
          ? "Direct marcado, e o lead como frio confirmado. Se seguiu o perfil, marque o follow também."
          : "Marcação removida.",
      };
    });
  }

  /**
   * "Já chamei por fora": a mensagem saiu por outro celular ou foi ligação, e
   * o WhatsApp do Radar nunca vai vê-la. Sem a marca, o lead seguia "nunca
   * abordado" e voltava à Fila do dia no dia seguinte.
   */
  function marcarFora(feito: boolean) {
    executar("mensagem", async () => {
      const r = await marcarContatoFora(lead.id, feito);
      if (!r.ok) {
        return { onde: "mensagem", tipo: "erro", texto: r.error ?? "Não consegui salvar." };
      }
      router.refresh();
      return {
        onde: "mensagem",
        tipo: "info",
        texto: feito
          ? "Marcado como chamado por fora. A cadência conta a partir de agora."
          : "Marcação removida.",
      };
    });
  }

  /** "Segui no Instagram": conta no limite de follows do dia, na Fila do dia. */
  function marcarDmBloqueada(bloqueada: boolean) {
    executar("mensagem", async () => {
      const r = await marcarDmInstagramBloqueada(lead.id, bloqueada);
      if (!r.ok) {
        return { onde: "mensagem", tipo: "erro", texto: r.error ?? "Não consegui salvar." };
      }
      router.refresh();
      return bloqueada
        ? {
            onde: "mensagem",
            tipo: "info",
            texto: "Marcado: a conta não aceita direct. O lead sai da fila do Instagram.",
          }
        : null;
    });
  }

  function marcarSeguido(seguido: boolean) {
    executar("mensagem", async () => {
      const r = await marcarSeguidoInstagram(lead.id, seguido);
      if (!r.ok) {
        return { onde: "mensagem", tipo: "erro", texto: r.error ?? "Não consegui salvar." };
      }
      router.refresh();
      return null;
    });
  }

  /**
   * Abre a conversa do lead no WhatsApp com o texto pronto, sem toque.
   *
   * Chamada depois da IA escrever, então não há mais o toque do usuário: o
   * navegador bloqueia aba nova (window.open) nessa hora. No celular vai pelo
   * esquema `whatsapp://` na própria aba — o sistema abre o app (o iPhone
   * pergunta antes) e o painel fica onde está. No computador tenta o wa.me em
   * aba nova; bloqueado, sobra o botão "Abrir no WhatsApp", que continua ali.
   *
   * Abrir não é enviar: nada é marcado aqui (ver estadoContato).
   */
  function abrirWhatsAppSozinho(texto: string): boolean {
    if (!numero) return false;
    const msg = encodeURIComponent(texto);
    if (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)) {
      window.location.href = `whatsapp://send?phone=${numero}&text=${msg}`;
      return true;
    }
    return window.open(`https://wa.me/${numero}?text=${msg}`, "_blank") !== null;
  }

  function analisar(
    gerarRascunho: boolean,
    onde: Onde,
    exigirMensagem = false,
    abrirWhatsApp = false,
  ) {
    executar(onde, async () => {
      const r = await reanalyzeLead(lead.id, {
        force: true,
        gerarRascunho,
        exigirMensagem,
        draftModel: modelo,
        // Só regrava quando mudou, para não tocar no lead à toa.
        ...(notasAlteradas ? { notas } : {}),
      });

      if (!r.ok) {
        return { onde, tipo: "erro", texto: r.error ?? "Falha na análise." };
      }

      router.refresh();

      // Sem isto, uma recusa da IA é indistinguível de um botão quebrado:
      // o spinner some e nada muda na tela.
      if (r.gerouRascunho) {
        // "Analisar" e "Gerar mensagem assim mesmo": já abre o WhatsApp com o
        // texto. Se a IA não escreveu (aguardar, descartar), não abre nada. Sem
        // WhatsApp confirmado, abrir só levaria ao aviso "isn't on WhatsApp".
        if (radarDisponivel && abrirWhatsApp && r.rascunho) {
          return {
            onde,
            tipo: "info",
            texto: "Mensagem gerada abaixo. Confira e toque em \"Enviar pelo WhatsApp\": o servidor envia.",
          };
        }
        if (abrirWhatsApp && r.rascunho && whatsapp !== false) {
          const abriu = abrirWhatsAppSozinho(ajustarSaudacao(r.rascunho));
          return {
            onde,
            tipo: "info",
            texto: abriu
              ? "Mensagem gerada — abrindo o WhatsApp. Se não abrir, toque em \"Abrir no WhatsApp\"."
              : "Mensagem gerada abaixo. O navegador não deixou abrir o WhatsApp sozinho: toque em \"Abrir no WhatsApp\".",
          };
        }
        return { onde, tipo: "info", texto: "Mensagem gerada abaixo." };
      }
      if (r.acao) {
        return {
          onde,
          tipo: "info",
          texto: `A IA reavaliou e manteve "${ACTION_LABEL[r.acao]}" — não escreveu mensagem.`,
        };
      }
      return { onde, tipo: "info", texto: "Análise concluída." };
    });
  }

  function salvarNotas() {
    executar("analise", async () => {
      const r = await updateLeadNotes(lead.id, notas);
      if (!r.ok) {
        return {
          onde: "analise",
          tipo: "erro",
          texto: r.error ?? "Não consegui salvar as instruções.",
        };
      }
      // As instruções mudam o que a IA lê: a análise roda já, sem forçar
      // rascunho (triagem; mensagem só para quente/morno, como no lote).
      const a = await reanalyzeLead(lead.id, { force: false, gerarRascunho: false });
      router.refresh();
      return {
        onde: "analise",
        tipo: "info",
        texto: a.ok
          ? "Instruções salvas e análise atualizada."
          : "Instruções salvas. A análise não atualizou agora; ela roda na próxima análise deste lead.",
      };
    });
  }

  async function copiar() {
    if (!rascunho.trim()) return;
    try {
      await navigator.clipboard.writeText(rascunho);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2000);
      if (analysis) {
        void registerDraftCopied(lead.id, analysis.id, rascunho);
      }
    } catch {
      setFeedback({
        onde: "mensagem",
        tipo: "erro",
        texto:
          "O navegador bloqueou a cópia. Selecione o texto e copie à mão.",
      });
    }
  }

  // Mesma regra da rota de busca: só nome com letra (o display_name às vezes é
  // o próprio LID do WhatsApp).
  // Vem de planilha: só vira link se for http(s), nunca `javascript:`.
  const perfil = linkDoPerfil(lead.perfil_url);

  const nomesParaInstagram = [
    ...new Set(
      [lead.sheet_name, lead.display_name]
        .map((n) => n?.trim())
        .filter((n): n is string => Boolean(n && /\p{L}/u.test(n))),
    ),
  ];

  return (
    <div className="space-y-4">
      {/* ---------------------------------------------------- identificação */}
      <Card variant="bordered">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="text-sm text-ink space-y-0.5">
            <p className="font-medium">{formatPhoneBR(lead.phone_e164)}</p>
            <TrocarTelefone
              leadId={lead.id}
              anteriores={lead.telefones_anteriores ?? []}
            />
            <JuntarLead leadId={lead.id} nomeAtual={leadDisplayName(lead)} />
            <NumeroErrado leadId={lead.id} marcadoEm={lead.numero_errado_em ?? null} />
            {lead.clinic_name ? <p>{lead.clinic_name}</p> : null}
            {/* De onde veio a prospecção (0031): o link leva ao perfil, que é
                onde se confere o endereço e o telefone antes de abordar. */}
            {perfil || lead.crm || lead.rqe ? (
              <p className="text-muted">
                {perfil ? (
                  <a
                    href={perfil}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline"
                  >
                    {origemDoPerfil(perfil) ?? "Perfil"}
                  </a>
                ) : null}
                {perfil && (lead.crm || lead.rqe) ? " · " : null}
                {[lead.crm, lead.rqe ? `RQE ${lead.rqe}` : null]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            ) : null}
            {instagram ? (
              <p>
                <a
                  href={instagramProfileUrl(instagram)}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={aoAbrirInstagram}
                  className="underline"
                >
                  @{instagram}
                </a>
                {/* O @ da planilha às vezes não existe mais, ou é de outra
                    pessoa. Daqui o dono busca outro (a IA evita o atual) ou
                    cola o certo. */}
                <button
                  type="button"
                  onClick={() => setTrocarInstagram((v) => !v)}
                  className="ml-2 text-xs text-muted underline"
                >
                  {trocarInstagram ? "cancelar" : "perfil errado?"}
                </button>
                {/* Às vezes não há @ certo para pôr no lugar: tira o errado
                    e deixa só o WhatsApp, o espelho de "Número errado". */}
                <button
                  type="button"
                  disabled={removendoArroba}
                  onClick={removerArroba}
                  className="ml-2 text-xs text-muted underline disabled:opacity-50"
                >
                  {removendoArroba ? "removendo…" : "remover @"}
                </button>
              </p>
            ) : (
              <>
                <BuscarInstagram
                  leadId={lead.id}
                  nomes={nomesParaInstagram}
                  especialidade={lead.specialty}
                />
                <InstagramNaoEncontrado
                  leadId={lead.id}
                  marcadoEm={lead.instagram_nao_encontrado_em ?? null}
                />
              </>
            )}
            {instagram && trocarInstagram ? (
              <BuscarInstagram
                leadId={lead.id}
                nomes={nomesParaInstagram}
                especialidade={lead.specialty}
                atual={instagram}
                onSalvo={() => setTrocarInstagram(false)}
              />
            ) : null}
            <CidadeEspecialidade
              leadId={lead.id}
              especialidade={lead.specialty}
              cidade={lead.city}
              uf={lead.uf}
            />
            <OrigemDosDados lead={lead} />
            <p className="text-muted text-xs">
              Origem: {lead.source} · última mensagem{" "}
              {relativeDays(lead.last_message_at)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {temperatura ? (
              <Badge variant={TEMPERATURE_VARIANT[temperatura]}>
                {isConfirmada(temperatura) ? "✓ " : ""}
                {TEMPERATURE_LABEL[temperatura]}
              </Badge>
            ) : null}
            {/* A situação marcada pelo dono ocupa o lugar da etapa lida pela
                IA, com ✓ como na temperatura. As duas usam "Novo", e mostrar
                a da IA depois de o dono marcar "Em conversa" parecia que a
                marcação não tinha pegado. */}
            {lead.status ? (
              <Badge variant="neutral">✓ {LEAD_STATUS_LABEL[lead.status]}</Badge>
            ) : analysis ? (
              <Badge variant="neutral">{STAGE_LABEL[analysis.stage]}</Badge>
            ) : (
              <Badge variant="neutral">sem análise</Badge>
            )}
            {lead.needs_analysis ? (
              <Badge variant="warning">
                {atualizandoAnalise ? "atualizando a análise…" : "análise desatualizada"}
              </Badge>
            ) : null}
            {jaChamadoHoje ? (
              <Badge variant="warning">
                já chamado hoje
                {jaChamadoHoje === "instagram"
                  ? " (Instagram)"
                  : jaChamadoHoje === "whatsapp"
                    ? " (WhatsApp)"
                    : ""}
              </Badge>
            ) : null}
            {/* Em destaque porque a linha da marca fica no meio dos resultados
                da busca, e passava batido. Some quando um @ é salvo. */}
            {!instagram && lead.instagram_nao_encontrado_em ? (
              <Badge variant="warning">Instagram não encontrado</Badge>
            ) : null}
          </div>
        </div>

        {extras.length > 0 ? (
          <div className="mt-4 pt-4 border-t border-line">
            <p className="text-xs uppercase tracking-wide text-muted mb-1.5">
              Da sua planilha
            </p>
            <dl className="text-sm grid gap-x-3 gap-y-1 sm:grid-cols-[auto_1fr]">
              {extras.map(([chave, valor]) => (
                <div key={chave} className="sm:contents">
                  <dt className="text-muted sm:text-right">{chave}</dt>
                  <dd className="text-ink m-0 min-w-0 [overflow-wrap:anywhere]">{valor}</dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}

        {rentals.length > 0 ? (
          <div className="mt-4 pt-4 border-t border-line">
            <p className="text-xs uppercase tracking-wide text-muted mb-1.5">
              Histórico na agenda
            </p>
            <ul className="text-sm text-ink space-y-0.5">
              {rentals.map((r) => (
                <li key={r.id}>
                  {r.date} · {r.equipmentName ?? "equipamento não informado"}
                  {r.price != null
                    ? ` · ${r.price.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}`
                    : ""}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* -------------------------------------------------------- conversa */}
        <Card variant="bordered" className="order-2 lg:order-1 min-w-0">
          <CardTitle className="text-xl mb-3">Conversa</CardTitle>
          {/*
            A altura da conversa é relativa à tela no celular: um bloco fixo de
            32rem ocuparia quase tudo e o scroll aninhado prenderia o dedo.
          */}
          {messages.length === 0 ? (
            <p className="text-sm text-muted">
              Nenhuma mensagem registrada. Este lead veio da planilha — conecte
              o WhatsApp e sincronize o histórico para ver a conversa aqui.
            </p>
          ) : (
            <ol className="space-y-2 max-h-[60vh] lg:max-h-[32rem] overflow-y-auto pr-1">
              {messages.map((m) => (
                <MessageBubble key={m.id} msg={m} />
              ))}
            </ol>
          )}
        </Card>

        {/* -------------------------------------------- análise e sugestão */}
        <div className="order-1 lg:order-2 space-y-4 min-w-0">
          <Card variant="bordered">
            <div className="flex items-start justify-between gap-3 mb-3">
              <CardTitle className="text-xl">Leitura da IA</CardTitle>
              <Button
                size="sm"
                variant="ghost"
                loading={pendente}
                onClick={() => analisar(true, "analise", false, true)}
              >
                {analysis ? "Reanalisar" : "Analisar"}
              </Button>
            </div>

            {/* ------------------------------ instruções para a IA */}
            <div className="mb-4 pb-4 border-b border-line">
              <label className="block">
                <span className="block text-xs uppercase tracking-wide text-muted mb-2">
                  Instruções para a IA
                </span>
                <textarea
                  value={notas}
                  disabled={pendente}
                  onChange={(e) => setNotas(e.target.value)}
                  rows={3}
                  maxLength={2000}
                  placeholder={'Ex.: "Já é cliente, alugou CO2 em março — ofereça data em outubro." ou "Seja direto e proponha fechar esta semana."'}
                  className="w-full px-3 py-2 text-base sm:text-sm bg-paper border border-line focus:border-ink focus:outline-none resize-y disabled:opacity-50"
                />
              </label>
              <div className="flex flex-wrap items-center gap-2 mt-1.5">
                <p className="text-xs text-muted flex-1 min-w-[12rem]">
                  Fica gravado neste lead e vale para toda análise dele,
                  inclusive a do lote. Reanalisar também salva.
                </p>
                {notasAlteradas ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={pendente}
                    onClick={salvarNotas}
                  >
                    Salvar sem analisar
                  </Button>
                ) : null}
              </div>
            </div>

            {/* ------------------------------------ quem escreve */}
            <div className="mb-4 pb-4 border-b border-line">
              <label className="block">
                <span className="block text-xs uppercase tracking-wide text-muted mb-2">
                  Quem escreve a mensagem
                </span>
                <select
                  value={modelo}
                  disabled={pendente}
                  onChange={(e) => setModelo(e.target.value as DraftModel)}
                  className="w-full px-3 py-2 text-base sm:text-sm bg-paper border border-line focus:border-ink focus:outline-none disabled:opacity-50"
                >
                  {DRAFT_MODELS.map((m) => (
                    <option key={m} value={m}>
                      {DRAFT_MODEL_LABEL[m]} — {custoEstimado(m)} ·{" "}
                      {DRAFT_MODEL_NOTE[m]}
                    </option>
                  ))}
                </select>
              </label>

              <p className="text-xs text-muted mt-1.5">
                {tokenProfile
                  ? "Estimativa por cima, calculada em cima do que as suas últimas análises de fato gastaram. A triagem continua no Haiku — só a redação muda."
                  : "Ainda não há histórico para estimar o custo. Os preços aparecem depois da primeira mensagem gerada."}{" "}
                Vale só para este clique; o botão de analisar em lote continua
                no padrão.
              </p>
            </div>

            {aviso("analise")}

            {/* -------------------------------------- situação à mão */}
            <div className="mb-4 pb-4 border-b border-line">
              <p className="text-xs uppercase tracking-wide text-muted mb-2">
                Situação
              </p>

              <div className="flex flex-wrap gap-1.5">
                {LEAD_STATUSES.map((v) => {
                  const ativo = situacao === v;
                  return (
                    <button
                      key={v}
                      type="button"
                      disabled={pendente}
                      onClick={() => marcarSituacao(ativo ? null : v)}
                      className={cn(
                        "px-2.5 py-1 text-xs border transition-colors disabled:opacity-50",
                        ativo
                          ? "bg-ink text-paper border-ink"
                          : "bg-paper text-ink border-line hover:border-ink",
                      )}
                    >
                      {LEAD_STATUS_LABEL[v]}
                    </button>
                  );
                })}
              </div>

              {/* O que a agenda sabe. Antes da conciliação da 0014 isto era
                  sempre vazio, inclusive para clientes antigos. */}
              {agenda ? (
                <p className="text-xs text-muted mt-2">
                  {rentals.length} locação(ões) na agenda · última{" "}
                  {relativeDays(rentals[0].date)}
                  {lead.status ? null : " · situação derivada daí"}
                </p>
              ) : (
                <p className="text-xs text-muted mt-2">
                  Nenhuma locação na agenda.
                </p>
              )}

              {lead.status ? (
                <button
                  type="button"
                  disabled={pendente}
                  onClick={() => marcarSituacao(null)}
                  className="text-xs text-muted underline mt-2 disabled:opacity-50"
                >
                  Voltar a seguir a agenda
                </button>
              ) : null}

              {descartando && situacao !== "descartado" ? (
                <MotivoDescarte
                  leadId={lead.id}
                  atual={null}
                  onEscolher={(m) => marcarSituacao("descartado", m)}
                  onCancelar={() => setDescartando(false)}
                />
              ) : situacao === "descartado" ? (
                <MotivoDescarte leadId={lead.id} atual={lead.motivo_descarte ?? null} />
              ) : null}

              {situacao !== "descartado" ? (
                <>
                  <ProximaAcao
                    leadId={lead.id}
                    proximaAcao={lead.proxima_acao ?? null}
                    responsavel={lead.responsavel ?? null}
                    obs={lead.obs_curta ?? null}
                  />
                  <RetomarDepois leadId={lead.id} atual={lead.snoozed_until} />
                </>
              ) : null}
            </div>

            {/* ------------------------------- tipo de resposta à mão */}
            <div className="mb-4 pb-4 border-b border-line">
              <p className="text-xs uppercase tracking-wide text-muted mb-2">
                Resposta do lead
              </p>

              <div className="flex flex-wrap gap-1.5">
                {TIPOS_RESPOSTA.map((v) => {
                  const ativo = tipoResposta === v;
                  return (
                    <button
                      key={v}
                      type="button"
                      disabled={pendente}
                      onClick={() =>
                        marcarResposta(lead.resposta_manual === v ? null : v)
                      }
                      className={cn(
                        "px-2.5 py-1 text-xs border transition-colors disabled:opacity-50",
                        ativo
                          ? "bg-ink text-paper border-ink"
                          : "bg-paper text-ink border-line hover:border-ink",
                      )}
                    >
                      {lead.resposta_manual === v ? "✓ " : ""}
                      {TIPO_RESPOSTA_LABEL[v]}
                    </button>
                  );
                })}
              </div>

              {lead.resposta_manual ? (
                <button
                  type="button"
                  disabled={pendente}
                  onClick={() => marcarResposta(null)}
                  className="text-xs text-muted underline mt-2 disabled:opacity-50"
                >
                  Voltar a seguir a regra automática
                </button>
              ) : (
                <p className="text-xs text-muted mt-2">
                  {tipoResposta
                    ? "Detectado pela regra automática. Toque para corrigir à mão."
                    : "A regra não marcou nada. Toque para marcar à mão."}{" "}
                  Vale para os filtros &ldquo;Resposta automática&rdquo; e
                  &ldquo;Nunca respondeu&rdquo; do radar.
                </p>
              )}
            </div>

            {/* ------------------------------------ temperatura à mão */}
            <div className="mb-4 pb-4 border-b border-line">
              <p className="text-xs uppercase tracking-wide text-muted mb-2">
                Qualificação
              </p>

              <div className="flex flex-wrap gap-1.5">
                {EFFECTIVE_TEMPERATURES.map((t) => {
                  const ativo = temperatura === t;
                  return (
                    <button
                      key={t}
                      type="button"
                      disabled={pendente}
                      onClick={() => marcarTemperatura(ativo ? null : t)}
                      className={cn(
                        "px-2.5 py-1 text-xs border transition-colors disabled:opacity-50",
                        ativo
                          ? "bg-ink text-paper border-ink"
                          : "bg-paper text-ink border-line hover:border-ink",
                      )}
                    >
                      {isConfirmada(t) ? "✓ " : ""}
                      {TEMPERATURE_LABEL[t]}
                    </button>
                  );
                })}
              </div>

              {/* A divergência fica à vista: marcar à mão não apaga o que o
                  modelo concluiu, e saber que ele discorda é informação. */}
              {lead.temperature_manual && analysis &&
              lead.temperature_manual !== analysis.temperature ? (
                <p className="text-xs text-muted mt-2">
                  Você marcou{" "}
                  <strong>{TEMPERATURE_LABEL[lead.temperature_manual]}</strong>;
                  a IA leu como {TEMPERATURE_LABEL[analysis.temperature]}.
                </p>
              ) : null}

              {lead.temperature_manual ? (
                <button
                  type="button"
                  disabled={pendente}
                  onClick={() => marcarTemperatura(null)}
                  className="text-xs text-muted underline mt-2 disabled:opacity-50"
                >
                  Voltar a seguir a IA
                </button>
              ) : (
                <p className="text-xs text-muted mt-2">
                  Seguindo a leitura da IA. Toque para marcar à mão — só você
                  pode confirmar.
                </p>
              )}
            </div>

            {!analysis ? (
              <p className="text-sm text-muted">
                Este lead ainda não foi analisado.
              </p>
            ) : (
              <div
                className={cn("space-y-3 text-sm", atualizandoAnalise && "opacity-40")}
                aria-busy={atualizandoAnalise}
              >
                {atualizandoAnalise ? (
                  <p className="text-xs text-accent font-medium">
                    Análise desatualizada, atualizando… O que está abaixo é da versão anterior.
                  </p>
                ) : null}
                {analysis.summary ? (
                  <p className="text-ink">{analysis.summary}</p>
                ) : null}

                {analysis.intent ? (
                  <p>
                    <span className="text-muted">O que ele quer: </span>
                    <span className="text-ink">{analysis.intent}</span>
                  </p>
                ) : null}

                {analysis.objections.length > 0 &&
                analysis.objections[0] !== "sem_objecao" ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-muted">Objeções:</span>
                    {analysis.objections.map((o) => (
                      <Badge key={o} variant="warning">
                        {OBJECTION_LABEL[o as Objection] ?? o}
                      </Badge>
                    ))}
                  </div>
                ) : null}

                {analysis.equipment_interest.length > 0 ? (
                  <p>
                    <span className="text-muted">Interesse: </span>
                    <span className="text-ink">
                      {analysis.equipment_interest.join(", ")}
                    </span>
                  </p>
                ) : null}

                <p className="text-xs text-muted pt-2 border-t border-line">
                  {analysis.model} · versão {analysis.version}
                  {analysis.confidence != null
                    ? ` · confiança ${Math.round(analysis.confidence * 100)}%`
                    : ""}
                  {analysis.cost_usd != null
                    ? ` · US$ ${Number(analysis.cost_usd).toFixed(4)}`
                    : ""}
                </p>
              </div>
            )}
          </Card>

          <Card variant="bordered">
            <CardTitle className="text-xl mb-1">Próxima mensagem</CardTitle>

            {analysis?.recommended_action ? (
              <p className="text-sm font-semibold text-accent tracking-tight mb-1">
                {ACTION_LABEL[analysis.recommended_action]}
              </p>
            ) : null}

            {analysis?.rationale ? (
              <p className="text-xs text-muted mb-3">{analysis.rationale}</p>
            ) : null}

            {analysis && !analysis.draft_message ? (
              <div className="mb-3">
                <p className="text-sm text-muted mb-2">
                  {analysis.recommended_action === "aguardar"
                    ? "A IA entendeu que a bola está com o lead e não há o que mandar agora."
                    : analysis.recommended_action === "descartar"
                      ? "A IA classificou este contato como fora do perfil."
                      : "Ainda não há rascunho para este lead."}
                </p>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={pendente}
                  onClick={() => analisar(true, "mensagem", true, true)}
                >
                  Gerar mensagem assim mesmo
                </Button>
              </div>
            ) : null}

            {rascunhoRepetido && !nuncaAbordado && !rascunho.trim() ? (
              <div className="mb-3">
                <p className="text-sm text-accent mb-2">
                  A sugestão da IA repetia a mensagem já enviada em{" "}
                  {new Date(rascunhoRepetido.sent_at).toLocaleDateString("pt-BR", {
                    timeZone: "America/Sao_Paulo",
                  })}
                  , então não foi colocada aqui.
                </p>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={pendente}
                  onClick={() => analisar(true, "mensagem", true)}
                >
                  Gerar nova mensagem
                </Button>
              </div>
            ) : null}

            {/*
              text-base no celular: abaixo de 16px o Safari do iPhone dá zoom
              na página inteira quando o campo recebe foco.
            */}
            {/*
              Rascunho da análise antiga enquanto a nova não chega (#200,
              ideia 2): esmaecido e sem "Copiar", para ninguém mandar texto
              escrito antes da última mensagem dele.
            */}
            {atualizandoAnalise ? (
              <p className="text-xs text-accent font-medium mb-1">
                Rascunho da análise anterior. Espere a atualização antes de copiar ou enviar.
              </p>
            ) : null}
            <textarea
              value={rascunho}
              onChange={(e) => setRascunho(e.target.value)}
              rows={7}
              placeholder="A mensagem sugerida aparece aqui. Você pode editar antes de enviar."
              className={cn(
                "w-full px-3 py-2 text-base sm:text-sm bg-paper border border-line focus:border-ink focus:outline-none resize-y",
                atualizandoAnalise && "opacity-40",
              )}
            />

            {emNegociacaoQuente({ lead, analysis, rentals: null }) ? (
              <p className="text-xs text-accent font-medium mt-1">
                Negociação quente: mande o próximo passo da conversa, não
                mensagem de apresentação ou pitch genérico.
                {lead.proxima_acao ? ` Próxima ação anotada: ${lead.proxima_acao}.` : ""}
              </p>
            ) : null}
            {repetida ? (
              <p className="text-xs text-accent mt-1">
                Esta mensagem é igual a uma já enviada a este lead em{" "}
                {new Date(repetida.sent_at).toLocaleDateString("pt-BR", {
                  timeZone: "America/Sao_Paulo",
                })}
                . Vale mudar antes de mandar.
              </p>
            ) : jaChamadoHoje ? (
              <p className="text-xs text-accent mt-1">
                Este lead já recebeu mensagem hoje. Confira a conversa antes de mandar outra.
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 mt-3">
              <Button size="sm" onClick={copiar} disabled={!rascunho.trim() || atualizandoAnalise}>
                {copiado ? "Copiado!" : "Copiar mensagem"}
              </Button>

              {nuncaAbordado && rascunho !== apresentacao ? (
                <Button size="sm" variant="ghost" onClick={() => setRascunho(apresentacao)}>
                  Usar apresentação por especialidade
                </Button>
              ) : null}
              {nuncaAbordado && rascunho === apresentacao && analysis?.draft_message ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setRascunho(ajustarSaudacao(analysis.draft_message ?? ""))}
                >
                  Usar mensagem da IA
                </Button>
              ) : null}

              {/* Sem WhatsApp confirmado, o botão só levaria ao aviso do app.
                  Com o envio pelo Radar disponível, ele some: quem envia é o servidor. */}
              {linkWhatsApp && whatsapp !== false && !radarDisponivel ? (
                <a
                  href={linkWhatsApp}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-4 py-2 text-sm font-medium border border-ink text-ink hover:bg-ink hover:text-paper transition-colors"
                >
                  Abrir no WhatsApp
                </a>
              ) : null}

              {instagram ? (
                <a
                  href={instagramDirectUrl(instagram)}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={aoAbrirInstagram}
                  className="px-4 py-2 text-sm font-medium border border-ink text-ink hover:bg-ink hover:text-paper transition-colors"
                >
                  Abrir no Instagram
                </a>
              ) : null}

              {whatsapp === false ? (
                <a
                  href={`tel:+${lead.phone_e164}`}
                  className="px-4 py-2 text-sm font-medium border border-ink text-ink hover:bg-ink hover:text-paper transition-colors"
                >
                  Ligar
                </a>
              ) : null}
            </div>

            {numero && whatsapp !== false ? (
              <EnviarPeloRadar
                leadId={lead.id}
                texto={atualizandoAnalise ? "" : rascunho}
                aoMudarEstado={setEnvioRadar}
                aoEnviar={() => router.refresh()}
              />
            ) : null}

            {/* Celular só ganha a linha quando há algo a dizer: "com WhatsApp,
                já há conversa" repetido em todo celular seria ruído. */}
            {fixo || verificando || erroWhatsApp || lead.whatsapp_verificado_em ? (
              <p className="text-xs text-muted mt-3">
                {verificando ? (
                  `Telefone ${tipoTelefone} — verificando se tem WhatsApp…`
                ) : erroWhatsApp ? (
                  <>
                    Não consegui verificar se este {tipoTelefone} tem WhatsApp:{" "}
                    {erroWhatsApp}{" "}
                  </>
                ) : whatsapp === false ? (
                  <>
                    <strong className="text-ink">
                      Este {tipoTelefone} não tem WhatsApp
                    </strong>{" "}
                    — o próprio WhatsApp respondeu,{" "}
                    {relativeDays(lead.whatsapp_verificado_em ?? null)}.{" "}
                  </>
                ) : lead.whatsapp_existe && lead.whatsapp_verificado_em ? (
                  <>
                    Telefone {tipoTelefone} com WhatsApp — confirmado{" "}
                    {relativeDays(lead.whatsapp_verificado_em)}.{" "}
                  </>
                ) : whatsapp ? (
                  `Telefone ${tipoTelefone} com WhatsApp — já há conversa por lá.`
                ) : null}
                {!verificando && (erroWhatsApp || lead.whatsapp_verificado_em) ? (
                  <button
                    type="button"
                    onClick={() => void verificar()}
                    className="underline hover:text-ink"
                  >
                    Verificar de novo
                  </button>
                ) : null}
              </p>
            ) : null}

            {/*
              De quem é a bola, em uma linha. O caso do Instagram é o único que
              fica de fora: o bloco logo abaixo já diz isso, com o botão de
              desmarcar junto, e repetir seria dizer duas vezes no mesmo cartão.
            */}
            {contato.estado === "aguardando_ele" &&
            contato.canal === "instagram" ? null : (
              <p className="text-xs text-muted mt-3">
                {contato.estado === "devo_responder"
                  ? `Ele falou por último ${relativeDays(contato.desde)} — responder é com você.`
                  : contato.estado === "aguardando_ele" && !contato.canal
                    ? `Você marcou este lead como ${LEAD_STATUS_LABEL[lead.status ?? "em_conversa"]}, então ele não conta como nunca abordado — mas nenhuma mensagem sua está registrada aqui.`
                    : contato.estado === "aguardando_ele" &&
                        lead.last_inbound_at &&
                        contato.desde &&
                        new Date(lead.last_inbound_at).getTime() <
                          new Date(contato.desde).getTime()
                    ? // Ele respondeu e nós já respondemos (#192): "ele ainda
                      // não respondeu" soava como se ele nunca tivesse escrito.
                      `Ele respondeu ${relativeDays(lead.last_inbound_at)} e você já respondeu ${relativeDays(contato.desde)}; agora é esperar a volta dele.`
                    : contato.estado === "aguardando_ele" &&
                        lead.contato_fora_em &&
                        contato.desde === lead.contato_fora_em
                    ? `Você chamou por fora do WhatsApp do Radar ${relativeDays(contato.desde)} e ele ainda não respondeu.`
                    : contato.estado === "aguardando_ele"
                    ? `Você mandou pelo WhatsApp ${relativeDays(contato.desde)} e ele ainda não respondeu.`
                    : lead.phone_e164
                      ? // Sem esta ressalva, o primeiro lead que ele abordar e
                        // vir marcado como "nunca abordado" parece defeito: a
                        // mensagem do WhatsApp só chega aqui quando volta do
                        // celular, na sincronização.
                        "Ninguém abordou este lead pelo WhatsApp do Radar. Se você chamou por outro celular ou ligou, marque abaixo: senão ele volta à Fila do dia."
                      : "Ninguém abordou este lead ainda."}
              </p>
            )}

            {contato.estado === "nunca_abordado" || lead.contato_fora_em ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {lead.contato_fora_em ? (
                  <>
                    <Badge variant="success" className="whitespace-nowrap">
                      ✓ chamado por fora · sem verificação
                    </Badge>
                    <span className="text-xs text-muted">{relativeDays(lead.contato_fora_em)}</span>
                    <button
                      type="button"
                      disabled={pendente}
                      onClick={() => marcarFora(false)}
                      className="text-xs text-muted underline disabled:opacity-50"
                    >
                      desmarcar
                    </button>
                  </>
                ) : (
                  <Button size="sm" variant="secondary" loading={pendente} onClick={() => marcarFora(true)}>
                    Já chamei por fora
                  </Button>
                )}
              </div>
            ) : null}

            {/* A marcação de envio fica em linha própria: ela não é uma saída
                para outro app como as de cima, é o registro de que já saiu. */}
            {instagram ? (
              <div className="mt-3 pt-3 border-t border-line space-y-2">
                {/*
                  Direct e follow são marcas independentes, cada uma com a sua
                  data e hora: marcar uma nunca esconde a outra. Antes, marcar
                  o direct escondia o botão do follow, e o follow feito depois
                  ficava sem registro (e fora do limite do dia).
                */}
                <div className="flex flex-wrap items-center gap-2">
                  {lead.instagram_sent_at ? (
                    <>
                      <Badge variant="success" className="whitespace-nowrap">
                        ✓ direct enviado
                      </Badge>
                      <span className="text-xs text-muted">
                        {dataHora(lead.instagram_sent_at)}
                      </span>
                      <button
                        type="button"
                        disabled={pendente}
                        onClick={() => marcarEnviado(false)}
                        className="text-xs text-muted underline disabled:opacity-50"
                      >
                        desmarcar
                      </button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={pendente}
                      onClick={() => marcarEnviado(true)}
                    >
                      Já enviei pelo Instagram
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {lead.instagram_seguido_em ? (
                    <>
                      <Badge variant="success" className="whitespace-nowrap">
                        ✓ seguido
                      </Badge>
                      <span className="text-xs text-muted">
                        {dataHora(lead.instagram_seguido_em)}
                      </span>
                      <button
                        type="button"
                        disabled={pendente}
                        onClick={() => marcarSeguido(false)}
                        className="text-xs text-muted underline disabled:opacity-50"
                      >
                        desmarcar
                      </button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={pendente}
                      onClick={() => marcarSeguido(true)}
                    >
                      Segui no Instagram
                    </Button>
                  )}
                </div>
                {/* #212: conta que só aceita direct de quem ela segue. */}
                <div className="flex flex-wrap items-center gap-2">
                  {lead.instagram_dm_bloqueada_em ? (
                    <>
                      <Badge variant="warning" className="whitespace-nowrap">
                        DM bloqueada pela conta
                      </Badge>
                      <span className="text-xs text-muted">
                        {dataHora(lead.instagram_dm_bloqueada_em)}
                      </span>
                      <button
                        type="button"
                        disabled={pendente}
                        onClick={() => marcarDmBloqueada(false)}
                        className="text-xs text-muted underline disabled:opacity-50"
                      >
                        desmarcar
                      </button>
                    </>
                  ) : !lead.instagram_sent_at ? (
                    <button
                      type="button"
                      disabled={pendente}
                      onClick={() => marcarDmBloqueada(true)}
                      className="text-xs text-muted underline disabled:opacity-50"
                    >
                      A conta não aceita direct
                    </button>
                  ) : null}
                </div>
                {!lead.instagram_sent_at ? (
                  <p className="text-xs text-muted">
                    O que sai pelo WhatsApp volta na sincronização e o painel
                    percebe sozinho. O Instagram não volta nunca — essa marca
                    é a única forma de o sistema saber. Marcar o direct também
                    põe o lead como frio confirmado.
                  </p>
                ) : null}
              </div>
            ) : null}

            {aviso("mensagem")}

            <p className="text-xs text-muted mt-3">
              A mensagem sai pelo seu WhatsApp, não pelo sistema. Revise antes
              de enviar — a IA erra.
            </p>

            {instagram ? (
              <p className="text-xs text-muted mt-1">
                &ldquo;Abrir no Instagram&rdquo; copia, no mesmo toque,{" "}
                {rascunho.trim()
                  ? "a mensagem acima"
                  : `a sua apresentação, começando com “${
                      tratamento ? `Olá, ${tratamento}!` : "Olá!"
                    }”`}
                . É só colar no direct de{" "}
                <a
                  href={instagramProfileUrl(instagram)}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={aoAbrirInstagram}
                  className="underline"
                >
                  @{instagram}
                </a>
                .
              </p>
            ) : null}
          </Card>
        </div>
      </div>
    </div>
  );
}

/** Os tiques do WhatsApp, em texto: o título traz a explicação. */
const STATUS_TIQUE: Record<NonNullable<WaMessage["status"]>, string> = {
  pendente: "🕓 pendente",
  enviada: "✓ enviada",
  entregue: "✓✓ entregue",
  lida: "✓✓ lida",
  falhou: "⚠ falhou",
};

function MessageBubble({ msg }: { msg: WaMessage }) {
  const daEmpresa = msg.direction === "out";
  const texto = msg.body ?? msg.caption ?? "";
  const rotulo = ehReacao(msg)
    ? "reação"
    : msg.message_type !== "text"
      ? (MEDIA_LABEL[msg.message_type] ?? "anexo")
      : null;

  return (
    <li className={cn("flex", daEmpresa ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[85%] min-w-0 px-3 py-2 text-sm",
          daEmpresa
            ? "bg-brand text-paper"
            : "bg-line/50 text-ink border border-line",
        )}
      >
        {rotulo ? (
          <p className={cn("text-xs mb-0.5", daEmpresa ? "text-paper/70" : "text-muted")}>
            {rotulo}
            {msg.media_url ? (
              <>
                {" · "}
                <a
                  href={msg.media_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline"
                >
                  abrir
                </a>
              </>
            ) : null}
          </p>
        ) : null}

        {/*
          `anywhere`, e não só `break-words`: um link comprido numa mensagem
          alargava a coluna inteira, a página ficava mais larga que a tela e o
          celular reduzia tudo (o cabeçalho ocupava só metade da largura).
        */}
        {texto ? <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{texto}</p> : null}

        <p
          className={cn(
            "text-[10px] mt-1",
            daEmpresa ? "text-paper/60" : "text-muted",
          )}
        >
          {new Date(msg.sent_at).toLocaleString("pt-BR", {
            day: "2-digit",
            month: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          })}
          {msg.provider === "instagram" ? " · Instagram" : null}
          {daEmpresa && msg.status ? (
            <span
              title={STATUS_ROTULO[msg.status]}
              className={cn("ml-1", msg.status === "falhou" ? "text-paper font-medium" : null)}
            >
              {" · "}
              {STATUS_TIQUE[msg.status]}
            </span>
          ) : null}
        </p>
      </div>
    </li>
  );
}

/** "19/12 às 14:32", no horário de São Paulo. */
function dataHora(iso: string): string {
  const d = new Date(iso);
  const dia = d.toLocaleDateString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
  });
  const hora = d.toLocaleTimeString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${dia} às ${hora}`;
}
