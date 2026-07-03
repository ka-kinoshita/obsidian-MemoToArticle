const express = require('express');
const fs = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk');

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.static('public'));

const VAULT_DIR = path.join(
  process.env.HOME || process.env.USERPROFILE,
  'iCloudDrive', 'iCloud~md~obsidian', 'KATORIELL_NOTE'
);
const MEMO_DIR = path.join(VAULT_DIR, 'Substack');
const OUTPUT_DIR = VAULT_DIR;

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

app.get('/api/files', (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const perPage = 10;

  try {
    const allFiles = fs.readdirSync(MEMO_DIR)
      .filter(f => f.endsWith('.md') && !f.endsWith('_article.md') && !f.endsWith('_要約.md') && !/-\d{8}\.md$/.test(f))
      .map(f => {
        const fullPath = path.join(MEMO_DIR, f);
        const mtime = fs.statSync(fullPath).mtimeMs;
        return { name: f, path: fullPath, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);

    const total = allFiles.length;
    const files = allFiles.slice((page - 1) * perPage, page * perPage)
      .map(({ name, path: p }) => ({ name, path: p }));
    const hasMore = page * perPage < total;

    res.json({ success: true, files, page, total, hasMore });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/files/:name', (req, res) => {
  const filePath = path.join(MEMO_DIR, req.params.name);
  if (!filePath.startsWith(MEMO_DIR)) {
    return res.status(403).json({ success: false, error: 'Access denied' });
  }
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    res.json({ success: true, content, filePath });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.post('/api/process', async (req, res) => {
  const { content, filePath } = req.body;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  try {
    const stream = anthropic.messages.stream({
      model: 'claude-sonnet-4-6',
      max_tokens: 8192,
      messages: [
        {
          role: 'user',
          content: `以下は走り書きメモです。内容がバラバラで複数の話題が混在している可能性があります。

まず内容を整理・要約し、そのうえで「涼蔭余情」のコンセプト（美しいものが消えたあとに残る余韻）に基づき、トピックごとに個別のエッセイ下書きを作成してください。

【メモ】
${content}

---

【Step 1: 要約】
- メモの中に含まれるトピック・モチーフを洗い出す
- 話題が異なると判断できるものは別トピックとして分ける
- バラバラな断片を共通するテーマで束ねる
- 各トピックの核心を簡潔に示す
- 素材として拾える情景・感覚・言い回しを列挙する

【Step 2: トピックごとの下書き（日本語）】
各トピックについて、それぞれ独立した下書きを作成する：
- 要約で見出したテーマを軸に構成する
- 説明より情景・感覚から入る書き出し
- 感情を直接名指しせず、場面や感覚で描写する
- 文末に「とか」「気がする」などの開放感・余韻を残す
- 余白を大切に——説明しすぎない
- 各下書き800〜1200字程度

必ず以下の形式で出力してください（下書きはトピック数ぶん繰り返す）：

## 要約

（全体のトピック整理・各テーマの核心・拾える素材）

## 下書き: トピック名A

（本文）

## 下書き: トピック名B

（本文）`,
        },
      ],
    });

    let fullText = '';

    stream.on('text', (text) => {
      fullText += text;
      res.write(`data: ${JSON.stringify({ type: 'delta', text })}\n\n`);
    });

    await stream.finalMessage();

    const savedFiles = [];

    if (filePath) {
      const base = path.basename(filePath, '.md');
      const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');

      const summaryMatch = fullText.match(/## 要約\n([\s\S]*?)(?=## 下書き:|$)/);
      const summaryBody = summaryMatch ? summaryMatch[1].trim() : '';

      const summaryPath = path.join(OUTPUT_DIR, `${base}_要約.md`);
      const summaryFile = `---\ntags:\n  - memo-要約\n  - substack\n---\n\n${summaryBody}`;
      fs.writeFileSync(summaryPath, summaryFile, 'utf8');
      savedFiles.push({ type: '要約', name: path.basename(summaryPath), path: summaryPath });

      const draftRegex = /## 下書き: (.+)\n([\s\S]*?)(?=## 下書き:|$)/g;
      let match;
      while ((match = draftRegex.exec(fullText)) !== null) {
        const topicName = match[1].trim();
        const draftBody = match[2].trim();
        const draftFileName = `${topicName}-${today}.md`;
        const draftPath = path.join(OUTPUT_DIR, draftFileName);
        const draftFile = `---\ntags:\n  - 下書き\n  - substack\n投稿: \n---\n\n${draftBody}`;
        fs.writeFileSync(draftPath, draftFile, 'utf8');
        savedFiles.push({ type: '下書き', name: draftFileName, path: draftPath, topic: topicName });
      }

      res.write(`data: ${JSON.stringify({ type: 'done', savedFiles })}\n\n`);
    } else {
      res.write(`data: ${JSON.stringify({ type: 'done', savedFiles: [] })}\n\n`);
    }

    res.end();
  } catch (error) {
    console.error(error);
    res.write(`data: ${JSON.stringify({ type: 'error', error: error.message })}\n\n`);
    res.end();
  }
});

const PORT = 3000;
app.listen(PORT, () => {
  console.log(`サーバー起動中: http://localhost:${PORT}`);
});