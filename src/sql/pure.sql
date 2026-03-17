-- 1. 纯全文检索函数 (FTS Only)
create or replace function fts_search_bi_metadata(
  query_tokens text,
  target_type text,
  match_count int default 10
) returns table (
  id bigint, entity_name text, entity_type text, description text, metadata jsonb, rrf_score float
) language sql as $$
  select id, entity_name, entity_type, description, metadata,
         ts_rank(search_vector, websearch_to_tsquery('simple', query_tokens))::float as rrf_score
  from bi_metadata
  where search_vector @@ websearch_to_tsquery('simple', query_tokens)
    and entity_type = target_type
  order by rrf_score desc
  limit match_count;
$$;

-- 2. 纯向量检索函数 (Vector Only)
create or replace function vector_search_bi_metadata(
  query_embedding vector(1024),
  target_type text,
  match_count int default 10
) returns table (
  id bigint, entity_name text, entity_type text, description text, metadata jsonb, rrf_score float
) language sql as $$
  select id, entity_name, entity_type, description, metadata,
         (1 - (embedding <=> query_embedding))::float as rrf_score
  from bi_metadata
  where entity_type = target_type
  order by embedding <=> query_embedding
  limit match_count;
$$;
