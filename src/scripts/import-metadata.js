import { createClient } from '@supabase/supabase-js';
import { OpenAIEmbeddings } from "@langchain/openai";
import { OllamaEmbeddings } from "@langchain/ollama";
import nodejieba from 'nodejieba';
import pLimit from 'p-limit';
import xlsx from 'xlsx';
import fs from 'fs/promises';
import path from 'path';
import dotenv from 'dotenv';

dotenv.config();

// --- 1. 配置中心 ---
const USE_API = process.env.USE_API === 'true'; 
const EMBEDDING_DIM = USE_API ? 1536 : 1024; // OpenAI: 1536, BGE-M3: 1024
const CONCURRENCY = USE_API ? 20 : 5; // API 模式并发高，本地模式并发低

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const limit = pLimit(CONCURRENCY);

const embeddings = USE_API 
  ? new OpenAIEmbeddings({ modelName: "text-embedding-3-small" }) 
  : new OllamaEmbeddings({ model: "bge-m3" });

/**
 * 核心逻辑：读取并解析不同格式的文件
 */
async function loadFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  
  if (ext === '.json') {
    return JSON.parse(await fs.readFile(filePath, 'utf-8'));
  } 
  
  if (['.xlsx', '.xls', '.csv'].includes(ext)) {
    const workbook = xlsx.readFile(filePath);
    const sheetName = workbook.SheetNames[0];
    const data = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName]);
    
    // 统一格式化：处理 aliases 字符串转数组
    return data.map(item => ({
      ...item,
      aliases: typeof item.aliases === 'string' ? item.aliases.split(/[，, ]+/) : (item.aliases || []),
      metadata: typeof item.metadata === 'string' ? JSON.parse(item.metadata) : (item.metadata || {})
    }));
  }
  throw new Error("不支持的文件格式");
}

/**
 * 执行导入逻辑
 */
async function runImport(filePath) {
  try {
    const data = await loadFile(filePath);
    console.log(`📂 已加载 ${data.length} 条数据，模式: ${USE_API ? 'API' : '本地'}`);

    // 2. 动态词库注入：防止核心指标被切碎
    data.forEach(item => {
      if (item.entity_name) nodejieba.insertWord(item.entity_name);
      item.aliases?.forEach(a => nodejieba.insertWord(a));
    });

    const tasks = data.map((item, index) => limit(async () => {
      try {
        // 生成分词串：包含名称、描述、别名
        const tokens = nodejieba.cut(`${item.entity_name} ${item.description || ''} ${item.aliases.join(' ')}`).join(' ');
        
        // 生成向量
        const vectorInput = `指标名称: ${item.entity_name}; 别名: ${item.aliases.join(',')}; 定义: ${item.description}`;
        const vector = await embeddings.embedQuery(vectorInput);

        const { error } = await supabase.from('bi_metadata').insert({
          entity_name: item.entity_name,
          entity_type: item.entity_type,
          description: item.description,
          aliases: item.aliases,
          processed_tokens: tokens,
          embedding: vector,
          metadata: item.metadata
        });

        if (error) throw error;
        console.log(`[${index+1}/${data.length}] ✅ ${item.entity_name} 导入成功`);
      } catch (err) {
        console.error(`[${index+1}] ❌ ${item.entity_name} 失败:`, err.message);
      }
    }));

    await Promise.all(tasks);
    console.log("✨ 任务全量执行完毕！");

  } catch (err) {
    console.error("💥 导入中断:", err.message);
  }
}

// 运行：支持 node universal_import.js data.xlsx
const filePath = process.argv[2] || './metadata.json';
runImport(filePath);
