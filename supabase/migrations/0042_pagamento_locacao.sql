-- ============================================================================
--  Lux Derma — Forma e status de pagamento da locação
--  ----------------------------------------------------------------------------
--  Rode no SQL Editor do Supabase. É seguro rodar mais de uma vez.
--
--  POR QUE
--
--  A locação já tinha cliente, data, horário, endereço, valor, frete,
--  Freddo, técnica e histórico de alterações (0038), mas não dizia como nem
--  se foi paga. O painel não sabia o que ainda falta receber.
--
--  O QUE MUDA
--
--  Três colunas novas em rentals, nulas por padrão. Nada existente muda. O
--  gatilho de histórico da 0038 já registra estas colunas sozinho.
-- ============================================================================

alter table public.rentals
  add column if not exists forma_pagamento text;

alter table public.rentals
  add column if not exists status_pagamento text;

alter table public.rentals
  add column if not exists pago_em date;

alter table public.rentals drop constraint if exists rentals_forma_pagamento_check;
alter table public.rentals
  add constraint rentals_forma_pagamento_check
  check (forma_pagamento is null or forma_pagamento in
    ('pix', 'dinheiro', 'cartao', 'transferencia', 'boleto', 'outro'));

alter table public.rentals drop constraint if exists rentals_status_pagamento_check;
alter table public.rentals
  add constraint rentals_status_pagamento_check
  check (status_pagamento is null or status_pagamento in ('pendente', 'parcial', 'pago'));

comment on column public.rentals.forma_pagamento is 'Pix, dinheiro, cartão, transferência, boleto ou outro.';
comment on column public.rentals.status_pagamento is 'Pendente, parcial ou pago. Nulo = não informado.';
comment on column public.rentals.pago_em is 'Dia em que o pagamento foi recebido.';
