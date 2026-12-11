-- ============================================================================
--  Lux Derma — nome do equipamento: SmartXide Punto
--  ----------------------------------------------------------------------------
--  O cadastro em `equipment` dizia "SmartXide Pulse", mas o aparelho é o
--  SmartXide Punto (DEKA), como no prompt da IA, na tabela de preços e na base
--  dos Parâmetros CO2. O nome do cadastro vai para:
--    - a mensagem de "Janelas da rota" ("O <equipamento> vai estar em ..."),
--    - o catálogo que a IA recebe junto do prompt,
--    - a agenda.
--  Só o nome muda; o id fica, então locações e ofertas continuam ligadas.
--  Rode no SQL Editor do Supabase. Seguro rodar mais de uma vez.
-- ============================================================================

update public.equipment
   set name = 'Laser CO2 SmartXide Punto - Deka'
 where name ilike '%smartxide pulse%';
