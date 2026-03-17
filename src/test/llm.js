import { ChatOpenAI } from '@langchain/openai';
import { PromptTemplate } from '@langchain/core/prompts';
import { StringOutputParser } from '@langchain/core/output_parsers';

import dotenv from 'dotenv';

dotenv.config();

const model = new ChatOpenAI({
  model: 'gpt-4o-mini',
  temperature: 0, // 必须为0，保证提取结果稳定
  timeout: 15000,
  maxRetries: 1,
  apiKey: process.env.OPENAI_API_KEY,
  configuration: process.env.OPENAI_BASE_URL
    ? { baseURL: process.env.OPENAI_BASE_URL }
    : undefined,
});

function parseEntityText(text) {
  return text
    .replace(/^提取结果[:：]?\s*/i, '')
    .split(/[,\n，、]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function getErrorDetails(error) {
  return {
    name: error?.name,
    message: error?.message,
    status: error?.status,
    code: error?.code,
    type: error?.type,
    cause: error?.cause?.message ?? error?.cause,
    response: error?.response?.data ?? error?.error,
  };
}

/**
 * 从自然语言中提取核心业务实体
 */
export async function extractEntities(query) { 
  try {
    const prompt = PromptTemplate.fromTemplate(`
      你是一个 BI 元数据助手。请从用户的问题中提取出核心的【指标】、【维度】或【时间关键词】。
      
      规则：
      1. 只提取业务相关的词汇（如：GMV、营收、城市、上个月）。
      2. 忽略语气词和操作指令（如：我想看、查一下、统计、分析、展示）。
      3. 保留原始的大小写。
      4. 结果以英文逗号分隔。
  
      用户问题：{query}
      提取结果：
    `);
  
    const chain = prompt.pipe(model).pipe(new StringOutputParser());
    const result = await chain.invoke({ query });
    const entities = parseEntityText(result);

    if (entities.length === 0) {
      throw new Error(`LLM 返回为空或格式不符合预期: ${JSON.stringify({ result })}`);
    }

    return entities;
  } catch (error) {
    console.error('LLM 提取失败', getErrorDetails(error));
    throw error;
  }
}
