/** O que a conferência com o WhatsApp devolve (rota /api/whatsapp/conferir). */

export type ConversaFaltando = {
  telefone: string;
  nome: string | null;
  leadId: string | null;
  nossas: number;
  deles: number;
  ultima: string;
};

export type ResultadoConferencia = {
  lidas: number;
  desde: string | null;
  completo: boolean;
  statusAtualizados: number;
  passaramAContar: number;
  faltando: ConversaFaltando[];
  semIdentificacao: { conversas: number; mensagens: number };
};
