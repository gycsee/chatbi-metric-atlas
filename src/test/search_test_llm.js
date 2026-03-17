import { createClient } from '@supabase/supabase-js';
import { OllamaEmbeddings } from '@langchain/ollama';
import nodejieba from 'nodejieba';
import fs from 'fs';
import dotenv from 'dotenv';

import { extractEntities } from './llm.js';

dotenv.config();

// 1. 初始化客户端
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
);
const embeddings = new OllamaEmbeddings({ model: 'bge-m3' });

// 2. 动态注入业务词典 (防止 GMV 被切碎)
const loadBusinessDict = () => {
  try {
    const data = JSON.parse(fs.readFileSync('./metadata.json', 'utf-8'));
    const words = new Set();
    data.forEach((item) => {
      words.add(item.entity_name);
      item.aliases?.forEach((a) => words.add(a));
    });
    words.forEach((word) => nodejieba.insertWord(word));
    console.log(`[INIT] 成功注入 ${words.size} 个业务词条到分词器`);
  } catch (e) {
    console.warn('[INIT] 未找到 metadata.json，跳过词典注入');
  }
};
// loadBusinessDict();

/**
 * 核心检索函数
 */
async function searchChatBI(query) {
  console.log(`\n${'='.repeat(50)}`);
  console.log(`🔍 用户问题: "${query}"`);

  const startTime = Date.now();

  // --- 新增：LLM 预处理 ---
  const entities = await extractEntities(query); 
  console.log(`🤖 LLM 提取实体: [ ${entities.join(' | ')} ] (耗时: ${Date.now() - startTime}ms)`);

  // 将提取出的实体拼接成搜索用的 tokens
  // 比如: ["GMV", "上个月"] -> "GMV 上个月"
  const tokens = entities.join(' '); 

  // A. 预处理：分词与向量化
  // const tokens = nodejieba.cut(query).join(' ');
  // console.log(`📡 分词结果: [ ${tokens} ]`);

  const vectorStartTime = Date.now();
  const queryText = tokens;
  const queryVector = await embeddings.embedQuery(query);
  console.log(`🧬 向量生成耗时: ${Date.now() - vectorStartTime}ms`);

  // B. 并发执行分类检索 (RPC)
  const rpcStartTime = Date.now();
  const [metricsRes, dimsRes] = await Promise.all([
    supabase.rpc('hybrid_search_bi_metadata', {
      query_text: queryText,
      query_tokens: tokens,
      query_embedding: queryVector,
      target_type: 'metric',
      match_count: 3,
    }),
    supabase.rpc('hybrid_search_bi_metadata', {
      query_text: queryText,
      query_tokens: tokens,
      query_embedding: queryVector,
      target_type: 'dimension',
      match_count: 5,
    }),
  ]);

  console.log(`⚡ 数据库 RPC 检索总耗时: ${Date.now() - rpcStartTime}ms`);

  if (metricsRes.error)
    console.error('❌ 指标检索错误:', metricsRes.error.message);
  if (dimsRes.error) console.error('❌ 维度检索错误:', dimsRes.error.message);

  // C. 格式化日志输出
  printResultTable('📊 匹配指标 (Metrics)', metricsRes.data);
  printResultTable('🗺️ 匹配维度 (Dimensions)', dimsRes.data);

  console.log(`✨ 总检索链路完成，耗时: ${Date.now() - startTime}ms`);
  return { metrics: metricsRes.data, dimensions: dimsRes.data };
}

/**
 * 日志辅助函数：打印美化表格
 */
function printResultTable(title, data) {
  console.log(`\n${title}:`);
  if (!data || data.length === 0) {
    console.log('   (无匹配项)');
    return;
  }
  const table = data.map((item) => ({
    名称: item.entity_name,
    表名: item.metadata?.table_name || '-',
    字段: item.metadata?.column_name || '-',
    RRF分数: item.rrf_score.toFixed(4),
    业务描述: (item.description || '').substring(0, 15) + '...',
  }));
  console.table(table);
}

// 执行测试
(async () => {
  await searchChatBI('我想看上个月的 GMV'); // 测试别名/精确匹配
  await searchChatBI('哪个渠道赚钱最多'); // 测试语义匹配 (赚钱 -> 毛利)
  await searchChatBI('ROI 比较高的品牌'); // 测试专业术语混排
  await searchChatBI('看看各渠道的 ROAS 情况'); // 系统必须从`渠道(维度)`和`投产比(别名包含 ROAS 的指标)`中准确召回
  await searchChatBI('统计一下老客户的回头率'); // 向量模型应识别出“回头率”对应`复购率(别名包含回购)`，“老客户”对应`复购率`的上下文
  await searchChatBI('查查 DOI 太高导致 OOS 的商品'); // 这完全是专业缩写匹配。通过全文检索命中`库存周转天数(DOI)`和`缺货率(OOS)`
  await searchChatBI('去年 Q4 哪个牌子最赚钱'); // 命中`季度(Q4)`, `品牌(牌子)`, `毛利额(赚钱)`
})();
