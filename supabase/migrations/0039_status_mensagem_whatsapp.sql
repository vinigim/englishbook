-- ============================================================================
--  Lux Derma — Status de cada mensagem enviada pelo WhatsApp
--  ----------------------------------------------------------------------------
--  Rode no SQL Editor do Supabase. É seguro rodar mais de uma vez.
--
--  POR QUE
--
--  O Radar tratava toda mensagem nossa que voltava do WhatsApp como "mandei",
--  sem saber se ela chegou. Em 18/12 a mensagem para uma clínica voltou só com
--  o primeiro tique (o servidor do WhatsApp recebeu) e o painel a contou como
--  contato feito, sem nenhuma confirmação de entrega.
--
--  Agora cada mensagem nossa tem um status verificável:
--
--    pendente  relógio no celular, ainda não saiu
--    enviada   um tique: o servidor do WhatsApp recebeu
--    entregue  dois tiques (ou lida): chegou no aparelho do lead
--    falhou    o WhatsApp recusou o envio
--
--  Mensagem recebida não tem status (fica nulo).
--
--  O QUE MUDA
--
--  Duas colunas novas em wa_messages, preenchidas aqui a partir do que a
--  própria mensagem já trazia gravado (o campo `status` do evento ao vivo e a
--  lista `MessageUpdate` do histórico). Nenhuma linha é apagada, e nenhum
--  outro campo é alterado.
-- ============================================================================

alter table public.wa_messages
  add column if not exists status text;

alter table public.wa_messages
  add column if not exists status_em timestamptz;

alter table public.wa_messages
  drop constraint if exists wa_messages_status_check;

alter table public.wa_messages
  add constraint wa_messages_status_check
  check (status is null or status in ('pendente', 'enviada', 'entregue', 'falhou'));

comment on column public.wa_messages.status is
  'Só mensagens nossas: pendente, enviada (1 tique), entregue (2 tiques ou lida) ou falhou. Nulo em mensagem recebida ou sem informação.';
comment on column public.wa_messages.status_em is
  'Quando o status foi lido do WhatsApp pela última vez que mudou.';

-- Preenche o que já está gravado. Vale o status mais avançado entre o campo
-- `status` do evento e os da lista `MessageUpdate`. ERROR só vale quando nada
-- indica que a mensagem chegou.
with lidos as (
  select
    m.id,
    array_remove(
      array[m.raw ->> 'status']
        || coalesce(
             (select array_agg(u ->> 'status')
                from jsonb_array_elements(
                       case when jsonb_typeof(m.raw -> 'MessageUpdate') = 'array'
                            then m.raw -> 'MessageUpdate' else '[]'::jsonb end
                     ) u),
             array[]::text[]
           ),
      null
    ) as brutos
  from public.wa_messages m
  where m.direction = 'out'
    and m.status is null
),
traduzidos as (
  select
    id,
    case
      when brutos && array['DELIVERY_ACK', 'READ', 'PLAYED'] then 'entregue'
      when brutos && array['SERVER_ACK'] then 'enviada'
      when brutos && array['ERROR'] then 'falhou'
      when brutos && array['PENDING'] then 'pendente'
      else null
    end as status
  from lidos
)
update public.wa_messages m
   set status = t.status
  from traduzidos t
 where m.id = t.id
   and t.status is not null;

create index if not exists wa_messages_saida_status_idx
  on public.wa_messages (lead_id, sent_at desc)
  where direction = 'out';

-- Última mensagem NOSSA de cada lead, com o status. A tela de divergências
-- cruza isto com as marcas do lead ("mandei", "chamei por fora").
-- security_invoker pelo mesmo motivo da 0011: sem ele a view ignoraria o RLS.
drop view if exists public.wa_ultima_saida;
create view public.wa_ultima_saida
  with (security_invoker = on)
  as
select distinct on (m.lead_id)
       m.lead_id, m.id as message_id, m.sent_at, m.status, m.status_em
  from public.wa_messages m
 where m.direction = 'out'
   and m.lead_id is not null
 order by m.lead_id, m.sent_at desc;

comment on view public.wa_ultima_saida is
  'Uma linha por lead: a mensagem nossa mais recente e o status dela.';
