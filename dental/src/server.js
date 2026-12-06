/** Local HTTP server (also works as the Cloud Run entrypoint). */
const http = require('node:http');
const { createApp } = require('./app');

const { route } = createApp(process.env);
const port = Number(process.env.PORT || 8787);

http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const out = await route({ method: req.method, path: req.url, headers: req.headers, rawBody: Buffer.concat(chunks).toString('utf8') });
    res.writeHead(out.status, out.headers);
    res.end(out.body);
  });
}).listen(port, () => console.log(`svaraa-dental listening on :${port} (mocks=${process.env.DENTAL_MOCKS === '1'})`));
