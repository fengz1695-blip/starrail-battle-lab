/**
 * Client for the official miyoushe "开拓者笔记" Star Rail wiki (https://bbs.mihoyo.com/sr/wiki/).
 *
 * The page is a Nuxt app; its data comes from a public, CDN-backed JSON API. Endpoints and the
 * channel ids below were read from the site's own requests (not guessed):
 *   list   /common/blackboard/sr_wiki/v1/home/content/list?app_sn=sr_wiki&channel_id=<id>
 *   detail /common/blackboard/sr_wiki/v1/content/info?app_sn=sr_wiki&content_id=<id>
 */
export const MIYO_WIKI = {
  name: '米游社·崩坏：星穹铁道WIKI（开拓者笔记）',
  home: 'https://bbs.mihoyo.com/sr/wiki/',
  cdnBase: 'https://act-api-takumi-static.mihoyo.com/common/blackboard/sr_wiki',
  apiBase: 'https://act-api-takumi.mihoyo.com/common/blackboard/sr_wiki',
  appSn: 'sr_wiki',
} as const;

/** Top-level catalogue channels of the wiki that the simulator needs. */
export const MIYO_CHANNELS = {
  characters: 18,
  lightCones: 19,
  enemies: 23,
  relics: 30,
} as const;

export type MiyoChannelKey = keyof typeof MIYO_CHANNELS;

export interface MiyoListEntry {
  content_id: number;
  title: string;
  create_time?: string;
  ext?: string;
}

export interface MiyoChannelList {
  id: number;
  name: string;
  list: MiyoListEntry[];
  /** JSON string: attribute list configuring the channel (filters, layout...). */
  ch_ext?: string;
}

export interface MiyoContentInfo {
  data: {
    content: {
      id: number;
      title: string;
      mtime?: string;
      ctime?: string;
      version?: number;
      summary?: string;
      /** Free-form HTML tab(s); enemy entries use this. */
      contents?: { name: string; text: string }[];
      /** Structured RPG template; character entries use this. */
      rpg_new_tmp_content?: unknown;
      ext?: string;
    };
    channel_list?: unknown;
  };
  retcode: number;
  message: string;
}

export function miyoChannelListUrl(channelId: number): string {
  return `${MIYO_WIKI.cdnBase}/v1/home/content/list?app_sn=${MIYO_WIKI.appSn}&channel_id=${channelId}&page_num=1&page_size=500`;
}

export function miyoContentInfoUrl(contentId: number | string): string {
  return `${MIYO_WIKI.cdnBase}/v1/content/info?app_sn=${MIYO_WIKI.appSn}&content_id=${contentId}`;
}

export const MIYO_HEADERS: Record<string, string> = {
  referer: 'https://bbs.mihoyo.com/sr/wiki/',
  origin: 'https://bbs.mihoyo.com',
};

/** Strip HTML to readable text, turning block/row boundaries into newlines and cells into " | ". */
export function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(br|\/p|\/tr|\/div|\/h\d|\/li|\/ul|\/table)[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}
