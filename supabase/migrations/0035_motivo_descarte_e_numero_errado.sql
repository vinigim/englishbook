-- ============================================================================
--  Lux Derma — Motivo do descarte e número errado
--  ----------------------------------------------------------------------------
--  Rode no SQL Editor do Supabase. É seguro rodar mais de uma vez.
--
--  POR QUE
--
--  "Descartado" dizia só que o lead saiu do radar, não por quê. O motivo
--  ajuda a revisar descartes depois (a regra é descartar só com certeza de
--  que não há interesse) e a não repetir o erro em leads parecidos.
--
--  Número errado: o telefone da planilha é de outra pessoa. Até aqui o lead
--  seguia na fila de WhatsApp e voltava a receber mensagem no número errado.
--  Marcado, o app trata o lead como sem WhatsApp: a fila passa a sugerir o
--  Instagram, e "Trocar telefone" na ficha resolve de vez.
--
--  O QUE MUDA
--
--  Duas colunas novas em wa_leads, nulas por padrão. Nenhum dado existente é
--  alterado.
-- ============================================================================

alter table public.wa_leads
  add column if not exists motivo_descarte text;

alter table public.wa_leads
  add column if not exists numero_errado_em timestamptz;

comment on column public.wa_leads.motivo_descarte is
  'Por que o dono descartou o lead (texto livre ou um dos motivos da tela).';
comment on column public.wa_leads.numero_errado_em is
  'Quando o dono marcou que o telefone é de outra pessoa. Nulo = número ok.';
