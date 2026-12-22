-- =========================================================
-- CHAT DE ATENDIMENTO DA NOVA ORBE
-- O navegador nunca fala com este banco. Só as funções em /api,
-- que usam a chave secreta (papel service_role), podem executar
-- o que está aqui. As regras de negócio (RN) seguem a modelagem.
-- =========================================================

create table public.atendentes (
  id uuid primary key references auth.users (id) on delete restrict,
  nome text not null check (char_length(nome) between 1 and 80),
  ativo boolean not null default true,
  criado_em timestamptz not null default now()
);

create table public.atendimentos (
  id uuid primary key default gen_random_uuid(),
  numero bigint generated always as identity unique,
  nome text not null check (char_length(nome) <= 60),
  sobrenome text not null check (char_length(sobrenome) <= 80),
  celular text not null check (char_length(celular) <= 11),
  email text check (char_length(email) <= 160),
  tipo_servico text not null
    check (tipo_servico in ('planilha', 'documento', 'apresentacao', 'material_grafico', 'outro')),
  status text not null default 'aguardando_atendimento'
    check (status in ('aguardando_atendimento', 'em_atendimento', 'aguardando_cliente', 'encerrado')),
  atendente_id uuid references public.atendentes (id),
  codigo_hash text,
  resultado text
    check (resultado in ('aceito', 'nao_aceito', 'sem_resposta', 'fora_do_escopo')),
  criado_em timestamptz not null default now(),
  ultima_mensagem_em timestamptz not null default now(),
  encerrado_em timestamptz,
  anonimizado_em timestamptz
);
create index atendimentos_retomada_idx on public.atendimentos (celular, codigo_hash);
create index atendimentos_fila_idx on public.atendimentos (status, ultima_mensagem_em);
create index atendimentos_atendente_idx on public.atendimentos (atendente_id);

create table public.mensagens (
  id bigint generated always as identity primary key,
  atendimento_id uuid not null references public.atendimentos (id) on delete cascade,
  autor text not null check (autor in ('cliente', 'atendente', 'sistema')),
  atendente_id uuid references public.atendentes (id),
  texto text not null check (char_length(texto) between 1 and 2000),
  criado_em timestamptz not null default clock_timestamp()
);
create index mensagens_atendimento_idx on public.mensagens (atendimento_id, id);
create index mensagens_atendente_idx on public.mensagens (atendente_id);

create table public.sessoes_cliente (
  id bigint generated always as identity primary key,
  atendimento_id uuid not null references public.atendimentos (id) on delete cascade,
  token_hash text not null unique,
  expira_em timestamptz not null default now() + interval '30 days',
  revogada_em timestamptz,
  criado_em timestamptz not null default now()
);
create index sessoes_atendimento_idx on public.sessoes_cliente (atendimento_id);

create table public.eventos (
  id bigint generated always as identity primary key,
  atendimento_id uuid not null references public.atendimentos (id) on delete cascade,
  tipo text not null,
  autor text not null check (autor in ('cliente', 'atendente', 'sistema')),
  atendente_id uuid references public.atendentes (id),
  criado_em timestamptz not null default clock_timestamp()
);
create index eventos_atendimento_idx on public.eventos (atendimento_id, id);
create index eventos_atendente_idx on public.eventos (atendente_id);

-- Controle de abuso. "chave" e "ip_hash" são hashes: não guardam
-- celular, e-mail nem IP em texto. A rotina diária apaga as linhas.
create table public.tentativas_acesso (
  id bigint generated always as identity primary key,
  acao text not null check (acao in ('abrir', 'retomar', 'login', 'codigo2f')),
  chave text not null,
  ip_hash text not null,
  sucesso boolean not null default false,
  criado_em timestamptz not null default clock_timestamp()
);
create index tentativas_chave_idx on public.tentativas_acesso (acao, chave, criado_em);
create index tentativas_ip_idx on public.tentativas_acesso (acao, ip_hash, criado_em);

-- Nenhum acesso direto: RLS ligado e sem políticas.
alter table public.atendentes enable row level security;
alter table public.atendimentos enable row level security;
alter table public.mensagens enable row level security;
alter table public.sessoes_cliente enable row level security;
alter table public.eventos enable row level security;
alter table public.tentativas_acesso enable row level security;

-- ---------------------------------------------------------
-- LIMITE DE TENTATIVAS
-- Reserva a tentativa ANTES de conferir a senha ou o código, para
-- que várias chamadas ao mesmo tempo não passem do limite.
-- Devolve null quando está bloqueado.
-- ---------------------------------------------------------
create function public.reservar_tentativa(
  p_acao text, p_chave text, p_ip text, p_limite_chave int, p_limite_ip int, p_minutos int
) returns bigint language plpgsql set search_path = '' as $$
declare
  v_desde timestamptz := clock_timestamp() - make_interval(mins => p_minutos);
  v_id bigint;
begin
  perform pg_catalog.pg_advisory_xact_lock(1, pg_catalog.hashtext(p_acao || p_chave));
  perform pg_catalog.pg_advisory_xact_lock(2, pg_catalog.hashtext(p_acao || p_ip));
  if (select count(*) from public.tentativas_acesso
      where acao = p_acao and chave = p_chave and not sucesso and criado_em > v_desde) >= p_limite_chave
  or (select count(*) from public.tentativas_acesso
      where acao = p_acao and ip_hash = p_ip and not sucesso and criado_em > v_desde) >= p_limite_ip
  then
    return null;
  end if;
  insert into public.tentativas_acesso (acao, chave, ip_hash)
  values (p_acao, p_chave, p_ip) returning id into v_id;
  return v_id;
end $$;

create function public.confirmar_tentativa(p_id bigint)
returns void language sql set search_path = '' as $$
  update public.tentativas_acesso set sucesso = true where id = p_id;
$$;

-- ---------------------------------------------------------
-- LADO DO CLIENTE
-- O atendimento é sempre descoberto pela sessão (token_hash),
-- nunca por um número enviado pelo navegador.
-- ---------------------------------------------------------
create function public.cliente_abrir(
  p_nome text, p_sobrenome text, p_celular text, p_email text, p_tipo text,
  p_detalhe text, p_boas_vindas text, p_codigo_hash text, p_token_hash text
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v public.atendimentos;
begin
  insert into public.atendimentos (nome, sobrenome, celular, email, tipo_servico, codigo_hash)
  values (p_nome, p_sobrenome, p_celular, p_email, p_tipo, p_codigo_hash)
  returning * into v;
  insert into public.sessoes_cliente (atendimento_id, token_hash) values (v.id, p_token_hash);
  insert into public.eventos (atendimento_id, tipo, autor) values (v.id, 'aberto', 'cliente');
  if p_detalhe is not null then
    insert into public.mensagens (atendimento_id, autor, texto) values (v.id, 'cliente', p_detalhe);
  end if;
  insert into public.mensagens (atendimento_id, autor, texto)
  values (v.id, 'sistema', replace(p_boas_vindas, '{numero}', 'NO-' || lpad(v.numero::text, greatest(4, length(v.numero::text)), '0')));
  return jsonb_build_object('numero', v.numero);
end $$;

create function public.cliente_sessao(p_token_hash text)
returns uuid language sql stable set search_path = '' as $$
  select atendimento_id from public.sessoes_cliente
  where token_hash = p_token_hash and revogada_em is null and expira_em > now();
$$;

create function public.cliente_estado(p_token_hash text, p_depois bigint)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v public.atendimentos;
begin
  select a.* into v from public.atendimentos a
  where a.id = public.cliente_sessao(p_token_hash) and a.anonimizado_em is null;
  if not found then raise exception 'sem_sessao'; end if;
  return jsonb_build_object(
    'numero', v.numero, 'nome', v.nome, 'status', v.status,
    'atendente', (select nome from public.atendentes where id = v.atendente_id),
    'pode_escrever', v.status <> 'encerrado' or v.encerrado_em > now() - interval '30 days',
    'mensagens', coalesce((
      select jsonb_agg(jsonb_build_object('id', m.id, 'autor', m.autor, 'texto', m.texto, 'em', m.criado_em) order by m.id)
      from public.mensagens m where m.atendimento_id = v.id and m.id > p_depois), '[]'::jsonb));
end $$;

create function public.cliente_enviar(p_token_hash text, p_texto text)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v public.atendimentos;
  v_msg bigint;
begin
  select a.* into v from public.atendimentos a
  where a.id = public.cliente_sessao(p_token_hash) and a.anonimizado_em is null for update;
  if not found then raise exception 'sem_sessao'; end if;
  if v.status = 'encerrado' and v.encerrado_em <= now() - interval '30 days' then
    raise exception 'prazo_encerrado';                                   -- RN06
  end if;
  if (select count(*) from public.mensagens where atendimento_id = v.id and autor = 'cliente'
      and criado_em > clock_timestamp() - interval '1 minute') >= 15 then
    raise exception 'muitas_mensagens';
  end if;
  insert into public.mensagens (atendimento_id, autor, texto)
  values (v.id, 'cliente', p_texto) returning id into v_msg;
  if v.status = 'encerrado' then
    update public.atendimentos set status = 'aguardando_atendimento', atendente_id = null,
      resultado = null, encerrado_em = null, ultima_mensagem_em = clock_timestamp() where id = v.id;
    insert into public.eventos (atendimento_id, tipo, autor) values (v.id, 'reaberto', 'cliente');
  else
    update public.atendimentos set ultima_mensagem_em = clock_timestamp(),
      status = case when status = 'aguardando_cliente' then 'em_atendimento' else status end
    where id = v.id;
    if v.status = 'aguardando_cliente' then
      insert into public.eventos (atendimento_id, tipo, autor) values (v.id, 'cliente_respondeu', 'cliente');
    end if;
  end if;
  return jsonb_build_object('id', v_msg, 'numero', v.numero, 'tipo', v.tipo_servico,
    'avisar', v.status in ('encerrado', 'aguardando_cliente'));
end $$;

create function public.cliente_retomar(p_celular text, p_codigo_hash text, p_token_hash text)
returns boolean language plpgsql set search_path = '' as $$
declare
  v_id uuid;
begin
  select id into v_id from public.atendimentos
  where celular = p_celular and codigo_hash = p_codigo_hash and anonimizado_em is null
    and (status <> 'encerrado' or encerrado_em > now() - interval '30 days');
  if not found then return false; end if;
  insert into public.sessoes_cliente (atendimento_id, token_hash) values (v_id, p_token_hash);
  insert into public.eventos (atendimento_id, tipo, autor) values (v_id, 'retomado', 'cliente');
  return true;
end $$;

create function public.cliente_sair(p_token_hash text)
returns void language sql set search_path = '' as $$
  update public.sessoes_cliente set revogada_em = now()
  where token_hash = p_token_hash and revogada_em is null;
$$;

-- Celular da própria sessão: necessário para calcular o hash do código novo.
create function public.cliente_celular(p_token_hash text)
returns text language sql stable set search_path = '' as $$
  select celular from public.atendimentos
  where id = public.cliente_sessao(p_token_hash) and anonimizado_em is null;
$$;

create function public.cliente_novo_codigo(p_token_hash text, p_codigo_hash text)
returns bigint language plpgsql set search_path = '' as $$
declare
  v_id uuid := public.cliente_sessao(p_token_hash);
  v_numero bigint;
begin
  if v_id is null then raise exception 'sem_sessao'; end if;
  update public.atendimentos set codigo_hash = p_codigo_hash where id = v_id returning numero into v_numero;
  update public.sessoes_cliente set revogada_em = now()
  where atendimento_id = v_id and token_hash <> p_token_hash and revogada_em is null;
  insert into public.eventos (atendimento_id, tipo, autor) values (v_id, 'codigo_trocado', 'cliente');
  return v_numero;
end $$;

-- ---------------------------------------------------------
-- LADO DO ATENDENTE
-- A identidade vem do login já conferido em /api/painel.
-- ---------------------------------------------------------
create function public.atendente_ativo(p_id uuid)
returns text language sql stable set search_path = '' as $$
  select nome from public.atendentes where id = p_id and ativo;
$$;

create function public.painel_estado(
  p_atendente uuid, p_aba text, p_busca text, p_conversa uuid, p_depois bigint
) returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_nome text := public.atendente_ativo(p_atendente);
  v_lista jsonb;
  v_conversa jsonb;
  -- Só procura por número ou celular quando a busca não é um nome.
  v_digitos text := case when p_busca ~* '^(no-?)?[0-9 ()+-]+$' then regexp_replace(p_busca, '\D', '', 'g') else '' end;
begin
  if v_nome is null then raise exception 'sem_permissao'; end if;

  select coalesce(jsonb_agg(to_jsonb(l) order by l.ordem), '[]'::jsonb) into v_lista from (
    select a.id, a.numero, a.nome, a.sobrenome, a.tipo_servico, a.status, a.ultima_mensagem_em, a.resultado,
      t.nome as atendente,
      (select left(m.texto, 90) from public.mensagens m
        where m.atendimento_id = a.id and m.autor <> 'sistema' order by m.id desc limit 1) as resumo,
      row_number() over (order by
        case when p_aba = 'encerrados' then a.encerrado_em end desc,
        a.ultima_mensagem_em) as ordem
    from public.atendimentos a left join public.atendentes t on t.id = a.atendente_id
    where a.anonimizado_em is null
      and case p_aba
        when 'fila' then a.status = 'aguardando_atendimento'
        when 'meus' then a.status = 'em_atendimento' and a.atendente_id = p_atendente
        when 'aguardando_cliente' then a.status = 'aguardando_cliente'
        when 'encerrados' then a.status = 'encerrado'
        else false end
      and (p_busca = ''
        or strpos(lower(a.nome || ' ' || a.sobrenome), lower(p_busca)) > 0
        or (v_digitos <> '' and (a.numero::text = ltrim(v_digitos, '0')
          or (length(v_digitos) >= 4 and strpos(a.celular, v_digitos) > 0))))
    order by ordem limit 100) l;

  if p_conversa is not null then
    select jsonb_build_object(
      'id', a.id, 'numero', a.numero, 'nome', a.nome, 'sobrenome', a.sobrenome, 'celular', a.celular,
      'email', a.email, 'tipo_servico', a.tipo_servico, 'status', a.status, 'resultado', a.resultado,
      'criado_em', a.criado_em, 'atendente', t.nome, 'meu', coalesce(a.atendente_id = p_atendente, false),
      'mensagens', coalesce((
        select jsonb_agg(jsonb_build_object('id', m.id, 'autor', m.autor, 'texto', m.texto, 'em', m.criado_em) order by m.id)
        from public.mensagens m where m.atendimento_id = a.id and m.id > p_depois), '[]'::jsonb),
      'eventos', coalesce((
        select jsonb_agg(jsonb_build_object('tipo', e.tipo, 'autor', e.autor, 'em', e.criado_em) order by e.id)
        from public.eventos e where e.atendimento_id = a.id), '[]'::jsonb))
    into v_conversa
    from public.atendimentos a left join public.atendentes t on t.id = a.atendente_id
    where a.id = p_conversa and a.anonimizado_em is null;
  end if;

  return jsonb_build_object('atendente', v_nome, 'lista', v_lista, 'conversa', v_conversa,
    'totais', (select jsonb_build_object(
      'fila', count(*) filter (where status = 'aguardando_atendimento'),
      'meus', count(*) filter (where status = 'em_atendimento' and atendente_id = p_atendente),
      'aguardando_cliente', count(*) filter (where status = 'aguardando_cliente'))
      from public.atendimentos where status <> 'encerrado' and anonimizado_em is null));
end $$;

create function public.painel_assumir(p_atendente uuid, p_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  if public.atendente_ativo(p_atendente) is null then raise exception 'sem_permissao'; end if;
  update public.atendimentos set atendente_id = p_atendente, status = 'em_atendimento'
  where id = p_id and atendente_id is null and status = 'aguardando_atendimento';  -- RN03
  if not found then raise exception 'ja_assumido'; end if;
  insert into public.eventos (atendimento_id, tipo, autor, atendente_id)
  values (p_id, 'assumido', 'atendente', p_atendente);
end $$;

create function public.painel_responder(p_atendente uuid, p_id uuid, p_texto text)
returns void language plpgsql set search_path = '' as $$
declare
  v_status text;
begin
  if public.atendente_ativo(p_atendente) is null then raise exception 'sem_permissao'; end if;
  select status into v_status from public.atendimentos
  where id = p_id and atendente_id = p_atendente and status in ('em_atendimento', 'aguardando_cliente') for update;
  if not found then raise exception 'nao_responsavel'; end if;
  insert into public.mensagens (atendimento_id, autor, atendente_id, texto)
  values (p_id, 'atendente', p_atendente, p_texto);
  update public.atendimentos set status = 'aguardando_cliente', ultima_mensagem_em = clock_timestamp() where id = p_id;
  if v_status = 'em_atendimento' then
    insert into public.eventos (atendimento_id, tipo, autor, atendente_id)
    values (p_id, 'atendente_respondeu', 'atendente', p_atendente);
  end if;
end $$;

create function public.painel_encerrar(p_atendente uuid, p_id uuid, p_resultado text)
returns void language plpgsql set search_path = '' as $$
begin
  if public.atendente_ativo(p_atendente) is null then raise exception 'sem_permissao'; end if;
  update public.atendimentos set status = 'encerrado', resultado = p_resultado, encerrado_em = now(),
    atendente_id = p_atendente
  where id = p_id and status <> 'encerrado' and (atendente_id is null or atendente_id = p_atendente);
  if not found then raise exception 'nao_responsavel'; end if;
  insert into public.mensagens (atendimento_id, autor, texto) values (p_id, 'sistema',
    'Este atendimento foi encerrado. Se precisar, escreva aqui em até 30 dias e ele volta para a fila.');
  insert into public.eventos (atendimento_id, tipo, autor, atendente_id)
  values (p_id, 'encerrado', 'atendente', p_atendente);
end $$;

create function public.painel_celular(p_atendente uuid, p_id uuid)
returns text language plpgsql stable set search_path = '' as $$
declare
  v_celular text;
begin
  if public.atendente_ativo(p_atendente) is null then raise exception 'sem_permissao'; end if;
  select celular into v_celular from public.atendimentos
  where id = p_id and anonimizado_em is null and (atendente_id is null or atendente_id = p_atendente);
  if not found then raise exception 'nao_responsavel'; end if;
  return v_celular;
end $$;

create function public.painel_novo_codigo(p_atendente uuid, p_id uuid, p_codigo_hash text)
returns void language plpgsql set search_path = '' as $$
begin
  perform public.painel_celular(p_atendente, p_id);  -- confere a permissão
  update public.atendimentos set codigo_hash = p_codigo_hash where id = p_id;
  update public.sessoes_cliente set revogada_em = now() where atendimento_id = p_id and revogada_em is null;
  insert into public.eventos (atendimento_id, tipo, autor, atendente_id)
  values (p_id, 'codigo_trocado', 'atendente', p_atendente);
end $$;

-- ---------------------------------------------------------
-- ROTINA DIÁRIA: encerra por inatividade e apaga dados vencidos
-- ---------------------------------------------------------
create function public.rotina_diaria()
returns void language plpgsql set search_path = '' as $$
declare
  v_id uuid;
begin
  for v_id in  -- RN05
    update public.atendimentos set status = 'encerrado', resultado = 'sem_resposta', encerrado_em = now()
    where status = 'aguardando_cliente' and ultima_mensagem_em < now() - interval '7 days' returning id
  loop
    insert into public.mensagens (atendimento_id, autor, texto) values (v_id, 'sistema',
      'Este atendimento foi encerrado após 7 dias sem resposta. Se ainda precisar, escreva aqui em até 30 dias.');
    insert into public.eventos (atendimento_id, tipo, autor) values (v_id, 'encerrado_inatividade', 'sistema');
  end loop;

  for v_id in  -- prazo de guarda: 6 meses após o encerramento
    update public.atendimentos set nome = '', sobrenome = '', celular = '', email = null,
      codigo_hash = null, anonimizado_em = now()
    where status = 'encerrado' and anonimizado_em is null and encerrado_em < now() - interval '6 months' returning id
  loop
    delete from public.mensagens where atendimento_id = v_id;
    delete from public.sessoes_cliente where atendimento_id = v_id;
  end loop;

  delete from public.sessoes_cliente where expira_em < now() or revogada_em < now() - interval '7 days';
  delete from public.tentativas_acesso where criado_em < now() - interval '1 day';
end $$;

-- ---------------------------------------------------------
-- PERMISSÕES: somente o servidor (service_role)
-- ---------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
