-- ============================================================================
--  Lux Derma — Directs, follows e WhatsApp novos feitos fora do app
--  ----------------------------------------------------------------------------
--  Rode no SQL Editor do Supabase. É seguro rodar mais de uma vez.
--
--  POR QUE
--
--  Os contadores do dia ("Directs hoje", "Follows hoje", "WhatsApp novos
--  hoje") só viam o que passava pelo app: a marca "Já enviei pelo Instagram",
--  a marca "Segui no Instagram" e as mensagens sincronizadas do WhatsApp. Em
--  18/12 o dono mandou 8 directs e follows direto no Instagram, e o painel
--  mostrava 0 de 10. O limite existe para não bloquear a conta, então um
--  contador que só vê metade é pior que nenhum.
--
--  Cada toque em "+1 feito fora do app" grava uma linha aqui, no dia de São
--  Paulo. O contador da tela soma o que o app viu com estas linhas. "−1"
--  apaga a linha mais recente do mesmo tipo no mesmo dia.
--
--  O QUE MUDA
--
--  Só uma tabela nova. Nenhum dado existente é alterado.
-- ============================================================================

create table if not exists public.limites_dia_registros (
  id         bigint generated always as identity primary key,
  dia        date not null,
  tipo       text not null check (tipo in ('direct', 'follow', 'whatsapp_novo')),
  criado_em  timestamptz not null default now()
);

create index if not exists limites_dia_registros_dia_idx
  on public.limites_dia_registros (dia, tipo);

comment on table public.limites_dia_registros is
  'Directs, follows e contatos novos de WhatsApp feitos fora do app, uma linha por unidade. Somam nos limites do dia da Fila do dia.';

alter table public.limites_dia_registros enable row level security;

drop policy if exists "limites_dia_registros_staff" on public.limites_dia_registros;
create policy "limites_dia_registros_staff"
  on public.limites_dia_registros
  for all
  to authenticated
  using (exists (select 1 from public.lux_staff s where s.user_id = auth.uid()))
  with check (exists (select 1 from public.lux_staff s where s.user_id = auth.uid()));
