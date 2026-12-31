-- ============================================================================
--  Lux Derma — DM do Instagram bloqueada pela conta do lead (#212)
--  ----------------------------------------------------------------------------
--  Algumas contas só aceitam direct de quem elas seguem (ou fecham as
--  mensagens). Não havia onde registrar isso no card: o lead voltava ao
--  "Primeiro contato pelo Instagram" e alguém tentava de novo.
--  Marcado, o lead sai da fila do Instagram e a ficha mostra o aviso.
--  Rode no SQL Editor do Supabase. Seguro rodar mais de uma vez.
-- ============================================================================

alter table public.wa_leads
  add column if not exists instagram_dm_bloqueada_em timestamptz;

comment on column public.wa_leads.instagram_dm_bloqueada_em is
  'Quando o dono marcou que a conta do lead não aceita direct (0045).';
