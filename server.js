import cors from 'cors';
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { v4 as uuidv4 } from 'uuid';

const execFileAsync = promisify(execFile);
const app = express();
const PORT = process.env.PORT || 3000;
const WORK_ROOT = '/tmp/resume-compiler';
const API_KEY = process.env.COMPILE_API_KEY;

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use('/outputs', express.static(WORK_ROOT));

function requireApiKey(req, res, next) {
  if (!API_KEY) return next();

  const authHeader = req.get('authorization') || '';
  const providedToken = authHeader.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length)
    : req.get('x-api-key');

  if (providedToken !== API_KEY) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

  next();
}

app.get('/', (_req, res) => {
  res.type('text/plain').send([
    'resume-latex-compiler is running.',
    '',
    'GET  /health',
    'POST /compile { tex: "..." }',
    '',
    API_KEY ? 'Auth: enabled' : 'Auth: disabled',
  ].join('\n'));
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'resume-latex-compiler' });
});

app.post('/compile', requireApiKey, async (req, res) => {
  const { tex } = req.body || {};

  if (!tex || typeof tex !== 'string') {
    return res.status(400).json({ error: 'Missing required string field: tex' });
  }

  const jobId = uuidv4();
  const jobDir = path.join(WORK_ROOT, jobId);
  const texPath = path.join(jobDir, 'current.tex');
  const pdfPath = path.join(jobDir, 'current.pdf');
  const previewBase = path.join(jobDir, 'preview-page');

  try {
    await fs.mkdir(jobDir, { recursive: true });
    await fs.writeFile(texPath, tex, 'utf8');

    await execFileAsync('latexmk', [
      '-pdf',
      '-interaction=nonstopmode',
      '-halt-on-error',
      '-file-line-error',
      'current.tex',
    ], {
      cwd: jobDir,
      timeout: 45000,
      maxBuffer: 1024 * 1024 * 10,
    });

    const { stdout: pdfInfo } = await execFileAsync('pdfinfo', [pdfPath], {
      timeout: 10000,
    });

    const pageMatch = pdfInfo.match(/^Pages:\s+(\d+)/m);
    const pageCount = pageMatch ? Number(pageMatch[1]) : null;

    await execFileAsync('pdftoppm', [
      '-png',
      '-r',
      '150',
      pdfPath,
      previewBase,
    ], {
      timeout: 25000,
    });

    const previewUrls = [];
    if (pageCount) {
      for (let i = 1; i <= pageCount; i += 1) {
        previewUrls.push(`/outputs/${jobId}/preview-page-${i}.png`);
      }
    }

    return res.json({
      ok: true,
      jobId,
      pageCount,
      status: pageCount === 1 ? 'pass' : 'review-needed',
      pdfUrl: `/outputs/${jobId}/current.pdf`,
      previewUrl: previewUrls[0] || null,
      previewUrls,
    });
  } catch (error) {
    let log = '';
    try {
      log = await fs.readFile(path.join(jobDir, 'current.log'), 'utf8');
    } catch {}

    return res.status(500).json({
      ok: false,
      error: error.message,
      log: log.slice(-8000),
    });
  }
});

app.listen(PORT, () => {
  console.log(`resume-latex-compiler listening on port ${PORT}`);
});
