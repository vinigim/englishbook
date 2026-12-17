/**
 * A mensagem parece resposta automática (robô da clínica), e não uma pessoa?
 *
 * Sem IA, por regra, e conferível: só padrões de texto que aparecem nos
 * modelos de saudação, ausência, menu e encerramento do WhatsApp Business e
 * dos atendentes virtuais. Não é confirmação: um template escrito com o nome
 * da secretária ("Seja bem-vindo! Me chamo Yasmim") entra, e uma pessoa que
 * escreve como robô também. Por isso ele vira um filtro para conferir, e não
 * muda o estado do lead.
 *
 * De propósito NÃO entra o "agradecemos o contato" solto: é a fórmula de
 * quem recusa à mão ("agradecemos o seu contato mas já temos o aparelho"). Só
 * vale a forma de terceira pessoa do modelo do WhatsApp Business ("Clínica X
 * agradece seu contato") e a de ausência ("Agradecemos sua mensagem. Não
 * estamos disponíveis…").
 */

/**
 * O WhatsApp Business põe um U+200E (marca de direção, invisível) no começo
 * da saudação e da mensagem de ausência que ele mesmo dispara. Pessoa nenhuma
 * digita esse caractere.
 */
const MARCA_DO_WHATSAPP_BUSINESS = /^\s*[*_]*\u200e/;

const PADROES: RegExp[] = [
  // Modelos do WhatsApp Business: "X agradece seu contato", "Agradecemos sua
  // mensagem. Não estamos disponíveis no momento".
  /\bagradece (o |a )?(seu |sua )?(contato|mensagem)/,
  /agradecemos (a )?sua mensagem\W+nao estamos/,
  /mensagem automatica/,
  /\bseja (muito )?bem[- ]?vind[oa]/,
  /\bbem[- ]?vind[oa] ?(\(a\)|\/a)/,
  /\bbem[- ]?vind[oa] (a|ao) /,
  /\bagradecemos (pelo |o |o seu |seu )?contato com (a|o) /,
  /\bvoce entrou em contato com\b/,
  // Ausência e horário.
  /nao estamos (disponive(l|is)|em atendimento|atendendo)/,
  /\bestamos ausentes\b/,
  /\b(clinica|consultorio|empresa) (esta )?fechad[oa] (neste|no) momento/,
  /\bfora do (nosso )?horario\b/,
  /\bestamos fora (da|do) (clinica|consultorio|empresa|unidade|escritorio)\b/,
  /\b(nossos? )?horarios? de atendimento\b/,
  /\brecebemos sua mensagem e\b/,
  /\bnosso atendimento e (realizado|de segunda|por ordem)/,
  /\batendimento: segunda/,
  /(retornaremos|responderemos|entraremos em contato|lhe responderemos|retornamos)( o seu contato| seu contato| (a )?sua mensagem)? (assim que|o mais breve|em breve|com)/,
  /\bpor ordem (de chegada|sequencial)/,
  /\bsao respondidas por ordem/,
  /\bpara agilizar(mos)? (o |seu |o seu |nosso )?atendimento/,
  /\bnao recebemos ligac/,
  /\bdeixe sua mensagem\b/,
  // Menus de atendente virtual: "1 - Agendar consulta 2 - …", "*1* - …".
  /(^|\s)\*?1\*? ?[-–—)] ?\S.*\s\*?2\*? ?[-–—)] ?\S/,
  /\bdigite \d/,
  /\b(digite|escolha|selecione) (o numero|a opcao|uma opcao|uma das opcoes|o profissional|o setor|o departamento)/,
  // Menu com números em emoji: "1️⃣ Dra. Fulana … 2️⃣ Dr. Beltrano".
  /1\ufe0f?\u20e3[\s\S]*2\ufe0f?\u20e3/,
  /\binforme o numero\b/,
  /\bassistente virtual\b/,
  // Encerramento e pesquisa de satisfação.
  /\batendimento (sera |foi )?(encerrado|finalizado)/,
  /\bfinalizando (o |o seu |seu )?atendimento/,
  /\bpor falta de interacao\b/,
  /\bnao e necessario responder\b/,
  /^atendimento iniciado por\b/,
  /\bcomo nao tivemos (interacao|retorno)/,
  /\bclassifique (a conversa|o atendimento|nosso atendimento)/,
  /\bprotocolo de atendimento\b/,
  /\bpesquisa de satisfacao\b/,
  /\bacionad[ao] automaticamente\b/,
  /\b(vou|vamos) encerrar o atendimento\b/,
  /\bcontinuaremos de onde parou\b/,
  // Canal desativado: o número só devolve o aviso.
  /\bcanal (de atendimento )?esta sendo descontinuado/,
  /\bmudando (o |nosso )?canal de atendimento\b/,
  /\bnao visualizamos as mensagens\b/,
];

function normalizar(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function pareceRespostaAutomatica(texto: string | null | undefined): boolean {
  if (!texto) return false;
  if (MARCA_DO_WHATSAPP_BUSINESS.test(texto)) return true;
  const t = normalizar(texto);
  return PADROES.some((p) => p.test(t));
}

/**
 * Texto que é só emoji, pontuação ou risada curta: "👍", "🙏🏻", "❤️", "ok!".
 * Quem responde só isso não está esperando nada da gente.
 */
const SO_REACAO = /^[\s\p{Extended_Pictographic}\p{Emoji_Modifier}‍️.!,;:()*_~-]*$/u;
const RISADA_OU_OK = /^(ok+|okay|blz|beleza|obg|obrigad[oa]|show|top|kk+|rs+|haha+)[\s.!]*$/;

export function eSoReacao(texto: string | null | undefined): boolean {
  if (!texto) return false;
  const t = texto.trim();
  if (!t) return false;
  if (SO_REACAO.test(t)) return true;
  return RISADA_OU_OK.test(normalizar(t));
}

/**
 * A última mensagem dele não pede resposta de gente: robô da clínica (texto de
 * saudação, ausência, menu ou botões de atendente virtual) ou só uma reação
 * (emoji, figurinha). A Fila do dia põe esses leads no fim, em "Resposta
 * automática ou só emoji", para "Responder" ficar com quem espera de verdade.
 *
 * Mídia (áudio, foto, vídeo) é de gente: entra em "Responder".
 */
export function semGenteEsperando(msg: {
  body: string | null;
  message_type: string | null;
  /** Para "other" sem texto: é álbum de fotos (gente) ou não? */
  album?: boolean;
}): boolean {
  switch (msg.message_type) {
    case "sticker":
      return true;
    case "other":
      // Com texto, é reação (o emoji vem no corpo); sem texto, são os botões
      // e listas de atendente virtual — menos o álbum de fotos, que é gente.
      return msg.body ? true : !msg.album;
    case "text":
    case null:
      return pareceRespostaAutomatica(msg.body) || eSoReacao(msg.body);
    default:
      return false;
  }
}
