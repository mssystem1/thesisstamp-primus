import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const publicDirectory = new URL('../public/', import.meta.url);
const pages = new Map([
  ['/', { file: 'index.html', contentType: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', contentType: 'text/css; charset=utf-8' }],
]);
const port = Number(process.env.PORT || 4173);

const server = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  const page = pages.get(request.url.split('?')[0]);
  if (!page) {
    response.writeHead(404).end();
    return;
  }

  try {
    const body = await readFile(new URL(page.file, publicDirectory));
    response.writeHead(200, { 'Content-Type': page.contentType });
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch (error) {
    console.error(error);
    response.writeHead(500).end();
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`ThesisStamp fixture demo at http://127.0.0.1:${server.address().port}/`);
});
