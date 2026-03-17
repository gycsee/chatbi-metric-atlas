import { createClient } from '@supabase/supabase-js';
import { OllamaEmbeddings } from '@langchain/ollama';
import nodejieba from 'nodejieba';
import fs from 'fs';
import dotenv from 'dotenv';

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
loadBusinessDict();

/**
 * 自动化批量对比测试 (指标 + 维度版)
 */
async function runBatchTest(testCases) {
  const modes = ['FTS', 'VECTOR', 'HYBRID'];

  for (const query of testCases) {
    console.log(`\n${'#'.repeat(60)}`);
    console.log(`🎯 测试案例: "${query}"`);
    console.log(`${'#'.repeat(60)}`);
    
    // 1. 预处理
    const tokens = nodejieba.cut(query).join(' ');
    console.log(`分词结果: "${tokens}"`);

    const queryVector = await embeddings.embedQuery(query);

    // 2. 模式循环：每个模式下同时查指标和维度
    for (const mode of modes) {
      const rpcName = {
        FTS: 'fts_search_bi_metadata',
        VECTOR: 'vector_search_bi_metadata',
        HYBRID: 'hybrid_search_bi_metadata',
      }[mode];

      // 并发请求指标和维度
      const [metricsRes, dimsRes] = await Promise.all([
        supabase.rpc(rpcName, {
          query_text: query,
          query_tokens: tokens,
          query_embedding: queryVector,
          target_type: 'metric',
          match_count: 3,
        }),
        supabase.rpc(rpcName, {
          query_text: query,
          query_tokens: tokens,
          query_embedding: queryVector,
          target_type: 'dimension',
          match_count: 3, // 维度也可以给 3-5 个
        }),
      ]);

      console.log(`\n🚀 [模式: ${mode}]`);

      // 检查错误
      if (metricsRes.error || dimsRes.error) {
        console.error(
          `   ❌ 错误: ${metricsRes.error?.message || dimsRes.error?.message}`,
        );
        continue;
      }

      // 合并结果并打印
      const combined = [...(metricsRes.data || []), ...(dimsRes.data || [])];

      if (combined.length === 0) {
        console.log('   ⚠️  无任何匹配结果');
      } else {
        const displayTable = combined.map((item, index) => ({
          类型: item.entity_type === 'metric' ? '📊 指标' : '🗺️ 维度',
          名称: item.entity_name,
          得分: (item.rrf_score || 0).toFixed(4),
          描述: (item.description || '').substring(0, 20) + '...',
        }));
        console.table(displayTable);
      }
    }
  }
}

// --- 4. 定义测试数组 ---
const testCases = [
  '我想看上个月的 GMV', // 测试别名/精确匹配
  '哪个渠道赚钱最多', // 测试语义匹配 (赚钱 -> 毛利)
  'ROI 比较高的品牌', // 测试专业术语混排
  '看看各渠道的 ROAS 情况', // 系统必须从`渠道(维度)`和`投产比(别名包含 ROAS 的指标)`中准确召回
  '统计一下老客户的回头率', // 向量模型应识别出“回头率”对应`复购率(别名包含回购)`，“老客户”对应`复购率`的上下文
  '查查 DOI 太高导致 OOS 的商品', // 这完全是专业缩写匹配。通过全文检索命中`库存周转天数(DOI)`和`缺货率(OOS)`
  '去年 Q4 哪个牌子最赚钱', // 命中`季度(Q4)`, `品牌(牌子)`, `毛利额(赚钱)`
  '广东的 GMV 是多少？',
  '淘宝的 GMV 是多少？',
];

// 执行批量测试
runBatchTest(testCases).then(() => console.log('\n✅ 所有测试用例执行完毕'));
