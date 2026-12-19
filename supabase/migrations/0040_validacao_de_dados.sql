-- ============================================================================
--  Lux Derma — Validação de celular e Instagram de média confiança
--  ----------------------------------------------------------------------------
--  Rode no SQL Editor do Supabase. É seguro rodar mais de uma vez.
--
--  POR QUE
--
--  Parte dos leads veio de planilha com o celular ou o Instagram achados em
--  sites de terceiros (catálogos, guias, agregadores), marcados com
--  "confiança: Média" na própria planilha (campo `extra`). Esses dados
--  entravam na Fila do dia como se fossem certos. O dono quer validar antes:
--  nada de média confiança contatado sem o aprovar dele.
--
--  O QUE MUDA
--
--  Três colunas novas em wa_leads, nulas por padrão. Nada existente é
--  alterado: a confiança continua lida do `extra` como veio da planilha.
-- ============================================================================

alter table public.wa_leads
  add column if not exists validacao_celular text;

alter table public.wa_leads
  add column if not exists validacao_instagram text;

alter table public.wa_leads
  add column if not exists validado_em timestamptz;

alter table public.wa_leads drop constraint if exists wa_leads_validacao_celular_check;
alter table public.wa_leads
  add constraint wa_leads_validacao_celular_check
  check (validacao_celular is null or validacao_celular in ('aprovado', 'rejeitado'));

alter table public.wa_leads drop constraint if exists wa_leads_validacao_instagram_check;
alter table public.wa_leads
  add constraint wa_leads_validacao_instagram_check
  check (validacao_instagram is null or validacao_instagram in ('aprovado', 'rejeitado'));

comment on column public.wa_leads.validacao_celular is
  'Decisão do dono sobre um celular de média confiança: aprovado ou rejeitado. Nulo = ainda não validado (ou não precisa).';
comment on column public.wa_leads.validacao_instagram is
  'Decisão do dono sobre um Instagram de média confiança: aprovado ou rejeitado. Nulo = ainda não validado (ou não precisa).';
comment on column public.wa_leads.validado_em is
  'Quando o dono deu a última decisão de validação.';
