import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const HOST = '127.0.0.1';
const PORT = 8787;
const MAX_QUESTION_LENGTH = 1600;
const OPENAI_URL = 'https://api.openai.com/v1/responses';
const ENV_FILE = new URL('./.env', import.meta.url);
const sadraImages = new Set([
  '/assets/sadra/01-embodied-beginning.webp',
  '/assets/sadra/02-sensation.webp',
  '/assets/sadra/03-imagination.webp',
  '/assets/sadra/04-intellect.webp',
  '/assets/sadra/05-spiritual-subsistence.webp',
]);
const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
const wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

const perspectives = {
  farabi: 'Al-Farabi',
  ikhwan: 'Ikhwan al-Safa, the Brethren of Purity',
  ibn_sina: 'Ibn Sina',
  sadra: 'Mulla Sadra',
};

const answerFormat = {
  type: 'json_schema',
  name: 'philosophical_perspectives',
  strict: true,
  schema: {
    type: 'object',
    properties: Object.fromEntries(Object.entries(perspectives).map(([id, name]) => [id, {
      type: 'array',
      description: `${name}: one or two short sentences answering the audience's question.`,
      minItems: 1,
      maxItems: 2,
      items: { type: 'string', description: 'One short, complete sentence.' },
    }])),
    required: Object.keys(perspectives),
    additionalProperties: false,
  },
};

const csp = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src 'self' data: blob:",
  'media-src blob: data:',
  "connect-src 'self' data: blob:",
  "frame-ancestors 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readApiKey() {
  const configuredKey = process.env.OPENAI_API_KEY?.trim();
  if (configuredKey) return configuredKey;
  try {
    const contents = await readFile(ENV_FILE, 'utf8');
    return parseEnv(contents.replace(/^\uFEFF/, '')).OPENAI_API_KEY?.trim() || '';
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new RequestError(415, 'Send an application/json request.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16384) {
      req.resume();
      throw new RequestError(413, 'The request is too large.');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError(400, 'The request did not contain valid JSON.');
  }
}

async function getPerspectives(question, instructions, key, model, fetchOpenAI) {
  let upstream;
  try {
    upstream = await fetchOpenAI(OPENAI_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        instructions,
        input: question,
        store: false,
        reasoning: { effort: 'low' },
        max_output_tokens: 1500,
        text: { format: answerFormat },
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
    });
  } catch (error) {
    if (error.name === 'TimeoutError') {
      throw new RequestError(504, 'OpenAI took too long to answer. Try again.');
    }
    throw new RequestError(502, 'Could not reach OpenAI. Check your internet connection and try again.');
  }

  if (!upstream.ok) {
    const code = await upstream.json().then(body => body?.error?.code, () => null);
    if (upstream.status === 401 || upstream.status === 403 || upstream.status === 404 || code === 'insufficient_quota') {
      console.error(`OpenAI Q&A unavailable (HTTP ${upstream.status}${code === 'insufficient_quota' ? ', insufficient quota' : ''}). Check the server credentials, model access, and API quota.`);
      throw new RequestError(503, 'Live Q&A is temporarily unavailable.');
    }
    if (upstream.status === 429) throw new RequestError(429, 'OpenAI is rate limiting requests. Try again shortly.');
    throw new RequestError(502, 'OpenAI could not complete the request. Try again.');
  }

  try {
    const response = await upstream.json();
    const content = response.output.filter(item => item.type === 'message').flatMap(item => item.content);
    if (content.some(part => part.type === 'refusal')) {
      throw new RequestError(422, 'OpenAI declined this question. Try rephrasing it as a question about the philosophers’ ideas.');
    }
    if (response.status !== 'completed') throw new Error('Incomplete response');

    const rawAnswer = content.filter(part => part.type === 'output_text').map(part => part.text).join('');
    const generated = JSON.parse(rawAnswer);
    const answers = Object.fromEntries(Object.keys(perspectives).map(id => {
      const sentences = generated[id];
      if (!Array.isArray(sentences) || sentences.length < 1 || sentences.length > 2) throw new Error('Invalid sentence count');
      const answer = sentences.map(sentence => {
        if (typeof sentence !== 'string' || !sentence.trim()) throw new Error('Empty sentence');
        const text = sentence.trim().replace(/\s+/g, ' ');
        if ([...sentenceSegmenter.segment(text)].length !== 1) throw new Error('Expected one sentence per item');
        return text;
      }).join(' ');
      const words = [...wordSegmenter.segment(answer)].filter(word => word.isWordLike);
      if (words.length > 30) throw new Error('Perspective is too long');
      return [id, answer];
    }));
    return { answers, requestId: upstream.headers.get('x-request-id') };
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(502, 'OpenAI did not return four brief perspectives. Try again.');
  }
}

export async function createPresentationServer({ fetchOpenAI = fetch, initialKey } = {}) {
  const [html, instructions] = await Promise.all([
    readFile(new URL('./index.html', import.meta.url)),
    readFile(new URL('./philosopher-prompt.txt', import.meta.url), 'utf8'),
  ]);
  const getApiKey = async () => initialKey?.trim() ?? await readApiKey();
  let generating = false;

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', csp);
    try {
      const address = `${HOST}:${server.address().port}`;
      const origin = `http://${address}`;
      if (req.headers.host !== address) throw new RequestError(403, 'Use the local presentation address.');
      const { method, url } = req;
      if (method === 'GET' && (url === '/' || url === '/index.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      if (method === 'GET' && sadraImages.has(url)) {
        const image = await readFile(new URL(`.${url}`, import.meta.url));
        res.writeHead(200, { 'Content-Type': 'image/webp' });
        res.end(image);
        return;
      }
      if (method === 'GET' && url === '/api/session') {
        sendJson(res, 200, { app: 'chla212a', available: Boolean(await getApiKey()) });
        return;
      }

      if (req.headers.origin !== origin) throw new RequestError(403, 'Open the local presentation to use its Q&A.');
      if (method === 'POST' && url === '/api/perspectives') {
        const data = await readJson(req);
        const question = typeof data?.question === 'string' ? data.question.trim() : '';
        if (!question || question.length > MAX_QUESTION_LENGTH) {
          throw new RequestError(400, `Enter a question of 1 to ${MAX_QUESTION_LENGTH} characters.`);
        }
        const key = await getApiKey();
        if (!key) throw new RequestError(503, 'Live Q&A is temporarily unavailable.');
        if (generating) throw new RequestError(409, 'Another question is in progress. Try again shortly.');
        generating = true;
        try {
          const { answers, requestId } = await getPerspectives(question, instructions, key, process.env.OPENAI_MODEL || 'gpt-5-mini', fetchOpenAI);
          if (requestId) res.setHeader('X-OpenAI-Request-Id', requestId);
          sendJson(res, 200, { answers });
        } finally {
          generating = false;
        }
        return;
      }
      throw new RequestError(404, 'This page was not found.');
    } catch (error) {
      if (error instanceof RequestError) sendJson(res, error.status, { message: error.message });
      else sendJson(res, 500, { message: 'The local server could not complete this request.' });
    }
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await createPresentationServer();
  let port = PORT;
  server.on('error', error => {
    if (error.code === 'EADDRINUSE' && port === PORT) {
      port = 0;
      server.listen(port, HOST);
      return;
    }
    console.error('Could not start the local presentation server.');
    process.exitCode = 1;
  });
  server.once('listening', () => console.log(`Presentation Q&A: http://${HOST}:${server.address().port}/#philosophers`));
  server.listen(port, HOST);
}
