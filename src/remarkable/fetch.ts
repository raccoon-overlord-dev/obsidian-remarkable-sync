import { requestUrl } from "obsidian";

/**
 * rmapi-js calls the global `fetch`, which CORS blocks in Obsidian's renderer ("Failed to fetch").
 * esbuild `inject`s this in place of every free `fetch` in the bundle, routing it through
 * `requestUrl`, which runs outside the renderer. Only the Response members rmapi-js reads exist.
 */
export async function fetch(url: string, init: RequestInit = {}): Promise<Response> {
  const body = init.body;
  const res = await requestUrl({
    url,
    method: init.method ?? "GET",
    headers: init.headers as Record<string, string> | undefined,
    body:
      body instanceof Uint8Array
        ? (body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer)
        : (body as string | ArrayBuffer | undefined),
    throw: false, // rmapi-js inspects status itself
  });
  return {
    ok: res.status >= 200 && res.status < 300,
    status: res.status,
    statusText: "",
    text: async () => res.text,
    json: async () => JSON.parse(res.text) as unknown,
    arrayBuffer: async () => res.arrayBuffer,
  } as Response;
}
