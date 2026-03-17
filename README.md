# @chatbi/kb-importer

用于将 BI 元数据导入 Supabase，并结合 `nodejieba`、全文检索、向量检索做指标/维度召回验证。

## 项目结构

```text
.
├── README.md
├── .env.example
├── metadata.json              # 默认导入样例
├── docs/
│   ├── query-examples.md      # 检索测试问题样例
│   └── search-results.md      # 一组检索输出结果
├── examples/
│   └── nodejieba-demo.js      # nodejieba 分词最小示例
├── src/
│   ├── index.js               # 类型占位导出
│   ├── scripts/
│   │   └── import-metadata.js # 元数据导入脚本
│   ├── sql/
│   │   ├── init.sql           # 建表、索引、混合检索函数
│   │   ├── pure.sql           # 纯 FTS / 纯向量检索函数
│   │   └── vector-dimension/
│   │       ├── ollama-bge-m3.sql
│   │       └── openai-text-embedding-3-small.sql
│   └── test/
│       ├── llm.js             # LLM 实体抽取
│       ├── search_test.js     # 本地分词 + RPC 检索测试
│       └── search_test_llm.js # LLM 预处理版检索测试
├── package.json
└── pnpm-lock.yaml
```

## 环境要求

- Node.js 18+
- `pnpm`
- 一个可写入的 Supabase 项目
- 二选一的向量能力
  - `USE_API=true`: OpenAI `text-embedding-3-small`
  - `USE_API=false`: 本地 Ollama `bge-m3`

## 快速开始

1. 安装依赖

```bash
pnpm install
```

2. 配置环境变量

```bash
cp .env.example .env
```

`.env.example` 中关键项如下：

```bash
SUPABASE_URL=...
SUPABASE_SERVICE_ROLE_KEY=...
USE_API=true
OPENAI_API_KEY=...
OPENAI_BASE_URL=https://api.openai.com/v1
```

3. 初始化 Supabase 表和检索函数

在 Supabase SQL Editor 中执行 [src/sql/init.sql](/Users/yachen/work/x-team/chat-bot/nodejieba/src/sql/init.sql)。

4. 导入元数据

```bash
pnpm run import-metadata
```

默认读取根目录的 `metadata.json`。如果要导入其他文件，可直接传参：

```bash
node src/scripts/import-metadata.js ./path/to/metadata.xlsx
```

## 常用命令

```bash
pnpm run import-metadata
pnpm run search-test
pnpm run search-test:llm
pnpm run demo:jieba
```

## 检索与测试说明

- [docs/query-examples.md](/Users/yachen/work/x-team/chat-bot/nodejieba/docs/query-examples.md)：收录自然语言查询样例。
- [docs/search-results.md](/Users/yachen/work/x-team/chat-bot/nodejieba/docs/search-results.md)：保存一组检索输出，便于观察召回效果。
- [src/test/search_test.js](/Users/yachen/work/x-team/chat-bot/nodejieba/src/test/search_test.js)：直接使用 `nodejieba` 分词后调用 Supabase RPC。
- [src/test/search_test_llm.js](/Users/yachen/work/x-team/chat-bot/nodejieba/src/test/search_test_llm.js)：先用 LLM 抽取实体，再做混合检索。

## Embedding 模式切换

### OpenAI 模式

- `USE_API=true`
- 在 `.env` 中配置 `OPENAI_API_KEY`
- 导入脚本会使用 `text-embedding-3-small`

### Ollama 模式

1. 安装并启动 Ollama。
2. 拉取模型：

```bash
ollama pull bge-m3
```

3. 将 `.env` 中的 `USE_API` 设为 `false`。

当前仓库提供了维度切换脚本目录 [src/sql/vector-dimension](/Users/yachen/work/x-team/chat-bot/nodejieba/src/sql/vector-dimension)，用于维护不同 embedding 维度下的 SQL 资源。

## 排障

### `nodejieba.node` 加载失败

```bash
xcode-select --install
pnpm install
pnpm rebuild nodejieba
```

### Supabase 向量维度不匹配

- Ollama BGE-M3 使用 `1024` 维。
- OpenAI `text-embedding-3-small` 使用 `1536` 维。
- 如果切换 embedding 模式，记得同步调整表结构和 SQL 函数签名。

## 当前整理结果

- 根目录只保留项目入口文件，样例和结果文档已移动到 `docs/`、`examples/`。
- SQL 资源从 `src/supabase-sql` 收敛为 `src/sql`，路径更短，也更容易维护。
- 测试脚本命名已统一，移除了带空格的文件名。
