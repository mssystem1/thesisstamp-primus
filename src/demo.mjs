import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const publicDirectory = new URL('../public/', import.meta.url);
const pages = new Map([
  ['/', { file: 'index.html', contentType: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', contentType: 'text/css; charset=utf-8' }],
]);
export function createDemoServer() {
  return createServer(async (request, response) => {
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
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const server = createDemoServer();
  server.listen(Number(process.env.PORT || 4173), '127.0.0.1', () => {
    console.log(`ThesisStamp fixture demo at http://127.0.0.1:${server.address().port}/`);
  });
}
