-- ============================================================================
--  Lux Derma — Próxima ação de cada lead
--  ----------------------------------------------------------------------------
--  Rode no SQL Editor do Supabase. É seguro rodar mais de uma vez.
--
--  POR QUE
--
--  O dono quer, em cada lead, a próxima ação, a data de retomada, o
--  responsável e uma observação curta. A data de retomada já existe
--  (`snoozed_until`): até ela o lead fica fora do pitch, e no dia ele volta
--  sozinho para a Fila do dia, na seção "Retomada de hoje".
--
--  O QUE MUDA
--
--  Três colunas novas em wa_leads, nulas por padrão. Nada existente muda.
-- ============================================================================

alter table public.wa_leads
  add column if not exists proxima_acao text;

alter table public.wa_leads
  add column if not exists responsavel text;

alter table public.wa_leads
  add column if not exists obs_curta text;

alter table public.wa_leads drop constraint if exists wa_leads_obs_curta_check;
alter table public.wa_leads
  add constraint wa_leads_obs_curta_check
  check (obs_curta is null or char_length(obs_curta) <= 280);

comment on column public.wa_leads.proxima_acao is 'Próxima ação combinada para o lead, em texto curto.';
comment on column public.wa_leads.responsavel is 'Quem faz a próxima ação.';
comment on column public.wa_leads.obs_curta is 'Observação curta do dono sobre o lead (até 280 caracteres).';
