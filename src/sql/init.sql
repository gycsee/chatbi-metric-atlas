-- 1. 扩展与基础准备
create extension if not exists vector;
create extension if not exists pg_trgm;

-- 2. 解决别名数组索引问题的不可变函数
create or replace function immutable_array_to_string(text[], text) 
returns text as $$ select array_to_string($1, $2); $$ language sql immutable;

-- 3. 元数据表
drop table if exists bi_metadata cascade;
create table bi_metadata (
  id bigserial primary key,
  entity_name text not null,
  entity_type text not null,
  description text,
  aliases text[],
  processed_tokens text,
  embedding vector(1024),
  metadata jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);

-- 4. 自动化生成全文检索列 (既利用 nodejieba 结果，又实现了权重压制)
-- 权重分配：entity_name(A:1.0), aliases(B:0.4), processed_tokens(C:0.2)
alter table bi_metadata add column search_vector tsvector 
  generated always as (
    setweight(to_tsvector('simple', entity_name), 'A') || 
    setweight(to_tsvector('simple', immutable_array_to_string(aliases, ' ')), 'B') ||
    setweight(to_tsvector('simple', coalesce(processed_tokens, '')), 'C')
  ) stored;

-- 5. 生产级索引
create index idx_bi_fts on bi_metadata using gin(search_vector);
create index idx_bi_vec on bi_metadata using hnsw (embedding vector_cosine_ops);
create index idx_bi_trgm_name on bi_metadata using gin (entity_name gin_trgm_ops);
create index idx_bi_trgm_alias on bi_metadata using gin (immutable_array_to_string(aliases, ' ') gin_trgm_ops);

-- 6. 商用级 RRF 搜索函数 (引入加权与降权逻辑)
create or replace function hybrid_search_bi_metadata(
  query_text text,
  query_tokens text,
  query_embedding vector(1024),
  target_type text default 'metric',
  match_count int default 10,
  rrf_k int default 60
) returns table (
  id bigint, entity_name text, entity_type text, description text, metadata jsonb, rrf_score float
) language plpgsql as $$
declare
  or_query tsquery := to_tsquery('simple', regexp_replace(trim(query_tokens), '\s+', ' | ', 'g'));
begin
  return query
  with 
  full_text as (
    -- 使用 ts_rank_cd 对加权向量效果更好
    select m.id, row_number() over (order by ts_rank_cd(search_vector, or_query) desc) as rank
    from bi_metadata m 
    where search_vector @@ or_query and m.entity_type = target_type
    limit match_count * 3
  ),
  semantic as (
    select m.id, row_number() over (order by embedding <=> query_embedding) as rank
    from bi_metadata m 
    where m.entity_type = target_type
    limit match_count * 3
  ),
  fuzzy as (
    select m.id, row_number() over (order by (m.entity_name <-> query_text) asc) as rank
    from bi_metadata m 
    where (m.entity_name % query_text or immutable_array_to_string(m.aliases, ' ') % query_text)
    and m.entity_type = target_type
    limit match_count * 3
  )
  select d.id, d.entity_name, d.entity_type, d.description, d.metadata,
    (
      coalesce(0.7 / (ft.rank + rrf_k), 0.0) + -- 【全文降权】从 1.0 降至 0.7，防止废话词干扰
      coalesce(1.3 / (s.rank + rrf_k), 0.0) +  -- 【语义加权】从 1.0 提至 1.3，增强语义召回
      coalesce(0.3 / (fz.rank + rrf_k), 0.0)   -- 【模糊降权】仅作为拼写纠错补充
    )::float as rrf_score
  from bi_metadata d
  left join full_text ft on d.id = ft.id
  left join semantic s on d.id = s.id
  left join fuzzy fz on d.id = fz.id
  where ft.id is not null or s.id is not null or fz.id is not null
  order by rrf_score desc limit match_count;
end; $$;

-- 7. 纯全文检索函数 (同步加权逻辑)
create or replace function fts_search_bi_metadata(
  query_tokens text,
  target_type text,
  match_count int,
  query_text text default '',
  query_embedding vector(1024) default null
) returns table (
  entity_name text, entity_type text, description text, metadata jsonb, rrf_score float
) language sql as $$
  select entity_name, entity_type, description, metadata,
         -- 使用 ts_rank_cd 适配加权向量
         ts_rank_cd(search_vector, to_tsquery('simple', regexp_replace(trim(query_tokens), '\s+', ' | ', 'g')))::float as rrf_score
  from bi_metadata
  where search_vector @@ to_tsquery('simple', regexp_replace(trim(query_tokens), '\s+', ' | ', 'g'))
    and entity_type = target_type
  order by rrf_score desc
  limit match_count;
$$;

-- 8. 纯向量检索函数
create or replace function vector_search_bi_metadata(
  query_embedding vector(1024),
  target_type text,
  match_count int,
  query_text text default '',
  query_tokens text default ''
) returns table (
  entity_name text, 
  entity_type text, 
  description text, 
  metadata jsonb, 
  rrf_score float
) language sql as $$
  select entity_name, entity_type, description, metadata,
         (1 - (embedding <=> query_embedding))::float as rrf_score
  from bi_metadata
  where entity_type = target_type
  order by embedding <=> query_embedding
  limit match_count;
$$;
