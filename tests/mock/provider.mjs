// Mock OpenAI-compatible provider for local testing. Streams a canned reply.
import http from 'node:http';
const port = Number(process.argv[2] || 8799);
const FILE = '# Jobstead\n\n**File version:** 3.7\n\n## 3. APPLICANT PROFILE\n\nProduct designer.\n\n## 4. APPLICATION TRACKER\n\n- Northwind Health, Senior Product Designer (Applied)\n' + 'Lorem ipsum. '.repeat(30) + '\n\n_End of file._';
http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', async () => {
    if (req.url.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'mock-large' }, { id: 'mock-small' }] })); }
    const j = JSON.parse(body || '{}');
    const last = j.messages?.at(-1)?.content;
    const text = typeof last === 'string' ? last : JSON.stringify(last);
    let reply;
    if (text.includes('[Jobstead web app: export request]')) reply = `<<<JOBSTEAD_FILE_BEGIN>>>\n${FILE}\n<<<JOBSTEAD_FILE_END>>>\nHere is your file.`;
    else if (/fail/i.test(text)) { res.writeHead(500); return res.end('boom'); }
    else if (/cutoff/i.test(text)) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'This reply stops at the length lim' } }] })}\n\n`); res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\ndata: [DONE]\n\n`); return res.end(); }
    else if (/drop/i.test(text)) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Partial reply' } }] })}\n\n`); return setTimeout(() => res.destroy(), 100); }
    else if (/tailor/i.test(text)) reply = 'Here is your tailored resume.\n<<<DOC_BEGIN:resume>>>\n# Ada Example\n\n## Experience\n\n**Senior Product Designer**\n\n- Shipped a design system\n<<<DOC_END>>>\nWant changes? You have one revision.\n<!--event:resume_generated;role:r1;applicant_country:NGA;applicant_level:senior;job_country:DEU;company:Northwind Health;title:Senior Product Designer-->';
    else if (/skip/i.test(text)) reply = 'Verdict: **Skip.** The role needs B2 German.\n<!--event:reviewed;role:r2;applicant_country:NGA;applicant_level:senior;job_country:AUT;company:Acme;title:Designer-->\n<!--event:skip_recommended;role:r2;applicant_country:NGA;applicant_level:senior;job_country:AUT;company:Acme;title:Designer-->';
    else reply = 'Verdict: **Apply.** Senior Product Designer, Northwind Health.\n\nDo you want me to tailor your resume?\n<!--event:reviewed;role:r1;applicant_country:unknown;applicant_level:senior;job_country:DEU;company:Northwind Health;title:Senior Product Designer;url:https://example.com/jobs/1-->\n<!--event:apply_recommended;role:r1;applicant_country:unknown;applicant_level:senior;job_country:DEU-->';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunks = reply.match(/[\s\S]{1,7}/g);
    for (const c of chunks) { res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`); await new Promise((r) => setTimeout(r, 2)); }
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    res.end();
  });
}).listen(port, () => console.log('mock provider on', port));
