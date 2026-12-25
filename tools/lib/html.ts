/** Quick structural summary of an HTML page: scripts, internal links, API-like paths, visible text. */
export interface HtmlSummary {
  title: string;
  generator: string[];
  scripts: string[];
  internalLinks: string[];
  apiPaths: string[];
  jsonLd: number;
  nextData: boolean;
  nuxtData: boolean;
  text: string;
}

export function summarizeHtml(html: string, textClamp = 1500): HtmlSummary {
  const title = html.match(/<title>([^<]*)<\/title>/i)?.[1] ?? '';
  const generator = html.match(/<meta[^>]+generator[^>]*>/gi) ?? [];
  const scripts = [...new Set([...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((match) => match[1]))];
  const internalLinks = [...new Set([...html.matchAll(/href=["'](\/[^"#]*)["']/g)].map((match) => match[1]))];
  const apiPaths = [...new Set([...html.matchAll(/["'`]((?:\/|https?:\/\/)[A-Za-z0-9_./-]*(?:api|data|json)[A-Za-z0-9_./-]*)["'`]/g)].map((match) => match[1]))];
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ');
  return {
    title,
    generator,
    scripts,
    internalLinks,
    apiPaths,
    jsonLd: (html.match(/application\/ld\+json/gi) ?? []).length,
    nextData: html.includes('__NEXT_DATA__'),
    nuxtData: html.includes('__NUXT_DATA__') || html.includes('window.__NUXT__'),
    text: [...text].slice(0, textClamp).join(''),
  };
}
