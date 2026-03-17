-- 1. 如果已存在则删除旧函数（参数类型不同必须先删除）
drop function if exists hybrid_search_bi_metadata;

-- 2. 修改表字段维度为 1024
alter table bi_metadata alter column embedding type vector(1024);

-- 3. 重新创建 RRF 混合搜索函数
create or replace function hybrid_search_bi_metadata(
  query_tokens text,
  query_embedding vector(1024), -- 匹配 BGE-M3
  match_count int default 5,
  rrf_k int default 60
) returns table (
  id bigint,
  entity_name text,
  entity_type text,
  description text,
  metadata jsonb,
  rrf_score float
) language plpgsql as $$
begin
  return query
  with full_text_results as (
    select m.id, row_number() over (order by ts_rank(search_vector, to_tsquery('simple', query_tokens)) desc) as rank
    from bi_metadata m
    where search_vector @@ to_tsquery('simple', query_tokens)
    limit match_count * 3
  ),
  semantic_results as (
    select m.id, row_number() over (order by embedding <=> query_embedding) as rank
    from bi_metadata m
    limit match_count * 3
  )
  select d.id, d.entity_name, d.entity_type, d.description, d.metadata,
    (coalesce(1.0 / (ft.rank + rrf_k), 0.0) + coalesce(1.0 / (sr.rank + rrf_k), 0.0))::float as rrf_score
  from bi_metadata d
  left join full_text_results ft on d.id = ft.id
  left join semantic_results sr on d.id = sr.id
  where ft.id is not null or sr.id is not null
  order by rrf_score desc
  limit match_count;
end;
$$;
