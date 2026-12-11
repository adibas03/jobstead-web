#!/usr/bin/env node
/**
 * Build-time only (brief §7A): pull Jobstead's README.md from GitHub, condense
 * it into the Home page's "What is Jobstead?" section, and write it to
 * src/generated/readme.json. The visitor's browser never fetches it.
 *
 * Condensing rule: sentences are EXTRACTED VERBATIM from fixed sections
 * (markdown removed, and long sentences cut at an em dash clause), never
 * rewritten, so the README's claims are not changed. If the README's
 * structure changes and a section can't be found, that section falls back to
 * the committed snapshot in src/data/readme-fallback.json. If GitHub can't be
 * reached at all, the whole snapshot is used. The build never fails here.
 *
 * Env: JOBSTEAD_REPO (default adibas03/jobstead), JOBSTEAD_BRANCH (default master),
 *      README_PATH (local file instead of fetching; used to refresh the snapshot).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const repo = process.env.JOBSTEAD_REPO || 'adibas03/jobstead';
const branch = process.env.JOBSTEAD_BRANCH || 'master';
const outFile = join(root, 'src/generated/readme.json');
const fallbackFile = join(root, 'src/data/readme-fallback.json');

const plain = (s) =>
  s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

const sentences = (p) => plain(p).match(/[^.!?]+[.!?]+(\s|$)/g)?.map((s) => s.trim()) ?? [plain(p)];

/** Cut "A thing — more detail." to "A thing." */
const short = (s) => {
  const i = s.indexOf(' — ');
  return i > 0 ? s.slice(0, i).replace(/[,;:]$/, '') + '.' : s;
};

function sectionsOf(md) {
  const out = { _intro: [] };
  let cur = '_intro';
  for (const block of md.split(/\n{2,}/)) {
    const h = /^##\s+(.+)$/m.exec(block);
    if (h && block.trim().startsWith('##')) {
      cur = plain(h[1]).toLowerCase();
      out[cur] = [];
      continue;
    }
    out[cur].push(block.trim());
  }
  return out;
}

const paras = (blocks) => blocks.filter((b) => b && !/^[-\d*>#[!]/.test(b) && !/^---$/.test(b));

function condense(md) {
  const s = sectionsOf(md);
  const find = (re) => Object.keys(s).find((k) => re.test(k));
  const r = {};

  // Intro: first prose paragraph that isn't the tagline.
  const intro = paras(s._intro).find((p) => !p.startsWith('*') && sentences(p).length);
  if (intro) r.intro = sentences(intro).slice(0, 1).join(' ');

  const prob = find(/problem/);
  if (prob) r.problem = sentences(paras(s[prob])[0] ?? '').slice(0, 2).join(' ');

  const who = find(/who it/);
  if (who) r.who = sentences(paras(s[who])[0] ?? '').slice(0, 1).join(' ');

  const honest = find(/honesty/);
  if (honest) r.honesty = sentences(paras(s[honest])[0] ?? '').slice(1, 2).join(' ');

  const how = find(/how to use/);
  if (how) {
    const items = s[how]
      .join('\n\n')
      .split('\n')
      .filter((l) => /^\d+\.\s/.test(l))
      .map((l) => short(sentences(l.replace(/^\d+\.\s+/, ''))[0] ?? ''))
      .filter(Boolean);
    if (items.length >= 3) r.steps = items;
  }

  const not = find(/is \*?not|is not/);
  if (not) {
    const leads = s[not]
      .join('\n')
      .split('\n')
      .map((l) => /^-\s+\*\*(Not (?:a guarantee|legal[^*]*))\.?\*\*/i.exec(l)?.[1])
      .filter(Boolean);
    if (leads.length) r.caveat = leads.map((l, i) => (i ? l.charAt(0).toLowerCase() + l.slice(1) : l)).join(', and ').replace(/\.$/, '') + '.';
  }
  return r;
}

async function main() {
  const fallback = JSON.parse(await readFile(fallbackFile, 'utf8').catch(() => '{}'));
  let md = null;
  try {
    if (process.env.README_PATH) md = await readFile(process.env.README_PATH, 'utf8');
    else {
      const res = await fetch(`https://raw.githubusercontent.com/${repo}/${branch}/README.md`);
      if (res.ok) md = await res.text();
    }
  } catch {
    md = null;
  }
  const got = md ? condense(md) : {};
  const keys = ['intro', 'problem', 'who', 'honesty', 'steps', 'caveat'];
  const result = { repo: `https://github.com/${repo}`, source: md ? 'live' : 'snapshot' };
  for (const k of keys) result[k] = got[k] ?? fallback[k];
  await mkdir(dirname(outFile), { recursive: true });
  await writeFile(outFile, JSON.stringify(result, null, 2) + '\n');
  if (process.argv.includes('--write-fallback')) await writeFile(fallbackFile, JSON.stringify(result, null, 2) + '\n');
  const missing = keys.filter((k) => !got[k]);
  process.stdout.write(`readme: ${result.source}${missing.length ? `, from snapshot: ${missing.join(', ')}` : ''}\n`);
}

main();
