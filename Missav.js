import 'lib/crypto-js.js';
import 'lib/jsencrypt.js';
import * as cheerio from 'lib/cheerio.min.js';
const parseHTML = html => cheerio.load(String(html || ''));
// Shared helpers inlined into every spider below, so each file stands alone.
const CryptoJS = globalThis.CryptoJS;
const JSE = () => new globalThis.JSEncrypt();
const utf8 = text => CryptoJS.enc.Utf8.parse(String(text));
const native = typeof globalThis.nativeCrypto === 'function' ? globalThis.nativeCrypto : null;
const hash = (alg, text) => native ? native({ op: 'hash', alg, dataText: String(text) }).hex : CryptoJS[alg.toUpperCase()](String(text)).toString();
const md5 = text => hash('md5', text);
const aesEncrypt = (text, key, iv, { mode = 'CBC', output = 'base64' } = {}) => {
    if (native) {
        const answer = native({ op: 'aes', encrypt: true, mode, keyText: String(key), ivText: mode === 'ECB' ? '' : String(iv), dataText: String(text), output: output === 'hex' ? 'hex' : 'base64' });
        return output === 'hex' ? answer.hex : answer.data;
    }
    const options = { mode: CryptoJS.mode[mode], padding: CryptoJS.pad.Pkcs7 };
    if (mode !== 'ECB') options.iv = utf8(iv);
    const cipher = CryptoJS.AES.encrypt(utf8(text), utf8(key), options).ciphertext;
    return output === 'hex' ? cipher.toString(CryptoJS.enc.Hex) : cipher.toString(CryptoJS.enc.Base64);
};
const aesDecrypt = (data, key, iv, { mode = 'CBC', input = 'base64' } = {}) => {
    if (native) {
        const request = { op: 'aes', encrypt: false, mode, keyText: String(key), ivText: mode === 'ECB' ? '' : String(iv), output: 'text' };
        request[input === 'hex' ? 'dataHex' : 'data'] = String(data).trim();
        return native(request).text;
    }
    const options = { mode: CryptoJS.mode[mode], padding: CryptoJS.pad.Pkcs7 };
    if (mode !== 'ECB') options.iv = utf8(iv);
    const cipher = (input === 'hex' ? CryptoJS.enc.Hex : CryptoJS.enc.Base64).parse(String(data).trim());
    return CryptoJS.AES.decrypt({ ciphertext: cipher }, utf8(key), options).toString(CryptoJS.enc.Utf8);
};
const rsaEncrypt = (text, publicKey) => {
    const rsa = JSE();
    rsa.setPublicKey(publicKey);
    const result = rsa.encrypt(String(text));
    if (!result) throw new Error('RSA encryption failed');
    return result;
};
const rsaDecrypt = (data, privateKey) => {
    const rsa = JSE();
    rsa.setPrivateKey(String(privateKey).replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''));
    const result = rsa.decrypt(String(data));
    if (result === false || result == null) throw new Error('RSA decryption failed');
    return result;
};
const randomHex = bytes => {
    let out = '';
    for (let i = 0; i < bytes; i++) out += Math.floor(Math.random() * 256).toString(16).padStart(2, '0');
    return out;
};
const formBody = data => Object.keys(data).map(key => encodeURIComponent(key) + '=' + encodeURIComponent(data[key] == null ? '' : data[key])).join('&');
const store = name => ({
    get: key => globalThis.local.get('spider_' + name, key),
    set: (key, value) => globalThis.local.set('spider_' + name, key, value == null ? '' : String(value)),
    json(key) { try { return JSON.parse(this.get(key) || 'null'); } catch { return null; } },
    setJSON(key, value) { this.set(key, JSON.stringify(value)); },
});

// MissAV (missav.live): MacCMS-style cards and a player page whose `eval(function(p,a,c,k,e,d)…` payload
// (Dean Edwards packer) names the surrit.com HLS address, or a UUID that builds `https://surrit.com/<uuid>/…`.
//
// Cloudflare: every HTML page of the site answers a managed challenge to a plain HTTP client, so three routes
// are used in order. 1) A direct request, which works when the network is not challenged. 2) A reader proxy
// (`reader`, default https://r.jina.ai/) that fetches the page over its own address and returns the original
// HTML; this carries the listing, detail and player page. 3) The app's own web player: `play` answers
// `parse: 1` with the page address, so Yingxia opens it in a real browser that can pass the check.
// A `cf_clearance` Cookie still works when nothing else does, but it is bound to one address and User-Agent
// and lapses within about half an hour, so it is the last thing to try. The reader is a third party: a free
// instance answers a few requests a second and may rate-limit or refuse. `"reader": ""` turns it off.
// ext: {"site": "https://missav.live/dm265/en", "cookie": "cf_clearance=...", "userAgent": "...",
//       "reader": "https://r.jina.ai/", "quality": "auto"}

const DEFAULT_SITE = 'https://missav.live/dm247/cn';
const DEFAULT_READER = 'https://r.jina.ai/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const COVER = 'https://fourhoi.com';
const CATEGORIES = [
    { type_id: 'new', type_name: '最近更新' },
    { type_id: 'release', type_name: '新作上市' },
    { type_id: 'chinese-subtitle', type_name: '中文字幕' },
    { type_id: 'uncensored-leak', type_name: '无码流出' },
    { type_id: 'amateur', type_name: '素人' },
    { type_id: 'fc2', type_name: 'FC2' }
];
const NOT_VIDEO = new Set([
    'new', 'release', 'chinese-subtitle', 'english-subtitle', 'uncensored-leak', 'amateur', 'fc2', 'popular',
    'search', 'actresses', 'genres', 'makers', 'series', 'labels', 'directors', 'tags', 'playlists', 'saved',
    'en', 'cn', 'zh', 'ja', 'dm265', 'login', 'signup', 'about', 'contact', 'dmca',
]);

const saved = store('missav');
let settings = {};
let config = null;

const clean = value => String(value || '').replace(/\s+/g, ' ').trim();

function siteConfig() {
    const raw = String(settings.site || saved.get('site') || DEFAULT_SITE).trim();
    const match = /^(https?:\/\/[^/\s?#]+)(\/[^?#\s]*)?/i.exec(raw) || /^(https?:\/\/[^/\s?#]+)(\/[^?#\s]*)?/i.exec(DEFAULT_SITE);
    const origin = match[1].replace(/\/+$/, '');
    let basePath = (match[2] || '').replace(/\/+$/, '');
    const language = String(settings.lang || 'auto').trim();
    if (language && language !== 'auto') {
        const dm = /^(\/dm\d+)(?:\/[a-z]{2,3})?$/i.exec(basePath);
        basePath = dm ? dm[1] + '/' + language : '/' + language;
    } else if (!basePath) {
        basePath = '/dm265/en';
    }
    const lang = (/\/([a-z]{2,3})$/i.exec(basePath) || [])[1] || 'en';
    return { origin, basePath, lang: lang.toLowerCase(), baseUrl: origin + basePath };
}

function userAgent() {
    return String(settings.userAgent || '').replace(/[\r\n]+/g, ' ').trim() || UA;
}

function pageHeaders(referer) {
    const h = {
        'User-Agent': userAgent(),
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
        Referer: referer || config.origin + '/',
    };
    const cookie = String(settings.cookie || '').replace(/[\r\n]+/g, '; ').trim();
    if (cookie) h.Cookie = cookie;
    return h;
}

// A Cloudflare answer, either the managed challenge or the firewall block page.
const CHALLENGE = /Just a moment|Attention Required|Enable JavaScript and cookies|cf-browser-verification|challenge-platform|__cf_chl_|Sorry, you have been blocked/i;

function isChallenge(code, body) {
    return (code === 403 || code === 503 || code === 429) && CHALLENGE.test(String(body || ''));
}

function readerPrefix() {
    const value = String(settings.reader == null ? DEFAULT_READER : settings.reader).trim();
    if (!value || value === '-' || /^(?:none|off|direct)$/i.test(value)) return '';
    return /\/$/.test(value) ? value : value + '/';
}

// The reader proxy fetches the page itself, so the request carries no site Cookie and no site Referer: only the
// address and the format it answers in. `x-respond-with: html` returns the untouched source.
function readerHtml(url) {
    const prefix = readerPrefix();
    if (!prefix) return '';
    const response = globalThis.req(prefix + url, {
        headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'X-Return-Format': 'html', 'x-respond-with': 'html' },
        timeout: 30000,
    });
    const code = response ? response.code : 0;
    let data = response && typeof response.content === 'string' ? response.content : '';
    if (code < 200 || code >= 300 || !data) return '';
    // Some reader builds open with a `Title: …` banner before the document; an HTML answer starts at `<`.
    if (data[0] !== '<') {
        const head = data.indexOf('<');
        if (head < 0) return '';
        data = data.slice(head);
    }
    // A reader that could not get through repeats the block page under a short warning banner.
    if (CHALLENGE.test(data) && !/class=["']thumbnail|og:title|player_aaaa/i.test(data)) return '';
    return data;
}

function fetchHtml(url, options) {
    const opts = options || {};
    const response = globalThis.req(url, { headers: pageHeaders(opts.referer || config.baseUrl), timeout: 20000 });
    const code = response ? response.code : 0;
    const data = response && typeof response.content === 'string' ? response.content : '';
    if (isChallenge(code, data) || !code) {
        // The site is challenging this address: fetch the same page through the reader proxy instead.
        const relayed = readerHtml(url);
        if (relayed) return relayed;
        if (!code) throw new Error('网络响应异常，请稍后重试');
        throw new Error('站点触发 Cloudflare 验证：阅读代理也没能取回页面。请换一个出口网络，或在源设置填写 cf_clearance Cookie 与对应 User-Agent（它会绑定 IP 并很快过期）');
    }
    if (code === 404) { if (opts.notFoundAsEmpty) return ''; throw new Error('请求的内容不存在'); }
    if (code === 429) throw new Error('请求过于频繁，请稍后再试');
    if (code === 401 || code === 403) { if (opts.notFoundAsEmpty) return ''; throw new Error('站点拒绝访问（HTTP ' + code + '），请检查网络或配置 Cookie'); }
    if (code < 200 || code >= 300) { if (opts.notFoundAsEmpty) return ''; throw new Error('站点请求失败（HTTP ' + code + '）'); }
    return data;
}

function absolute(raw, base) {
    const text = String(raw || '').trim();
    if (!text || /^(?:javascript|data|blob|#)/i.test(text)) return '';
    if (text.startsWith('//')) return 'https:' + text;
    if (/^https?:\/\//i.test(text)) return text;
    try { return new URL(text, base || config.origin + '/').href; } catch { return ''; }
}

function codeOf(href, origin) {
    let path = String(href || '').trim();
    if (path.startsWith(origin)) path = path.slice(origin.length);
    else if (/^https?:\/\//i.test(path)) { const m = /^https?:\/\/[^/]+(\/.*)$/i.exec(path); if (!m) return null; path = m[1]; }
    path = path.split(/[?#]/)[0].replace(/\/+$/, '');
    if (!path || path[0] !== '/') return null;
    const parts = path.split('/').filter(Boolean);
    if (!parts.length) return null;
    for (let i = 0; i < parts.length - 1; i++) {
        if (/^(?:actresses|genres|makers|series|labels|directors|tags|search|playlists|saved)$/i.test(parts[i])) return null;
    }
    const slug = parts[parts.length - 1];
    if (!slug || NOT_VIDEO.has(slug.toLowerCase()) || /^dm\d+$/i.test(slug)) return null;
    if (!/^[a-zA-Z0-9_-]{3,120}$/.test(slug) || !/[0-9-]/.test(slug)) return null;
    return { id: slug.toLowerCase(), path };
}

function posterUrl(raw) {
    const value = String(raw || '').trim();
    if (!value || /\.(?:mp4|webm|m3u8|ts|mov|mkv|avi|mp3|m4a|ogg)(?:[?#]|$)/i.test(value)) return '';
    if (/(?:placeholder|loading|blank|spacer|1x1|logo|favicon|avatar|empty)\.(?:gif|png|svg|jpg|webp)/i.test(value.split(/[?#]/)[0])) return '';
    return value;
}

// 封面清晰度：fourhoi.com 同一部片有多个尺寸，实测 ssni-888 的
//   cover-t.jpg  330x222   31 KB   （旧版用的这张，糊）
//   cover-n.jpg  800x538  152 KB
//   cover.jpg    800x538  153 KB
// 所以统一升到 cover.jpg。图床认不出 cover.jpg 时会退回 cover-n.jpg。
function bigCover(url) {
    const text = String(url || '');
    if (!text) return '';
    if (!/^https?:\/\/(?:[a-z0-9-]+\.)?fourhoi\.com\//i.test(text)) return text;
    return text.replace(/\/cover(?:-t|-n|-s)?\.(jpg|jpeg|png|webp)$/i, '/cover.jpg');
}

function card(block, origin) {
    const $ = parseHTML(block);
    let info = null, title = '', alt = '';
    $('a[href]').each((i, element) => {
        const link = $(element);
        const found = codeOf(link.attr('href'), origin);
        if (!found) return;
        if (!info) info = found;
        const text = clean(link.text());
        if (text.length >= 3 && !/^\d{1,2}:\d{2}(?::\d{2})?$/.test(text) && !/^(?:HD|4K|NEW|VR)$/i.test(text)) title = text;
        const image = link.find('img').first();
        if (!alt && image.attr('alt')) alt = clean(image.attr('alt'));
    });
    if (!info) return null;
    const name = (title || alt || info.id.toUpperCase()).slice(0, 240);
    const item = { vod_id: info.id, vod_name: name };
    let poster = '';
    $('img').each((i, element) => {
        if (poster) return;
        const image = $(element);
        for (const attribute of ['data-src', 'data-original', 'data-lazy-src', 'src']) {
            const value = image.attr(attribute);
            if (!value) continue;
            const candidate = posterUrl(absolute(value.split(',')[0].trim().split(/\s+/)[0], origin + '/'));
            if (/^https?:\/\//i.test(candidate)) { poster = candidate; return; }
        }
    });
    if (!poster) {
        const covered = /https?:\/\/(?:[a-z0-9-]+\.)?fourhoi\.com\/([a-zA-Z0-9_-]+)\//i.exec(block);
        poster = COVER + '/' + (covered ? covered[1] : info.id) + '/cover.jpg';
    }
    if (poster) item.vod_pic = bigCover(poster);
    return item;
}

function cards(html, origin) {
    if (!html) return [];
    const out = [], seen = new Set();
    const starts = [];
    const regex = /<div\b[^>]*class=["'][^"']*\bthumbnail\b[^"']*["'][^>]*>/gi;
    let match;
    while ((match = regex.exec(html)) !== null) starts.push(match.index);
    for (let i = 0; i < starts.length; i++) {
        const end = i + 1 < starts.length ? starts[i + 1] : Math.min(html.length, starts[i] + 4500);
        const item = card(html.slice(starts[i], end), origin);
        if (!item || seen.has(item.vod_id)) continue;
        seen.add(item.vod_id);
        out.push(item);
        if (out.length >= 1000) return out;
    }
    if (out.length) return out;
    // The grid changed shape: group every anchor that names a code and parse the surrounding block.
    const grouped = new Map();
    const anchors = /<a\b([^>]*\bhref=["']([^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi;
    while ((match = anchors.exec(html)) !== null) {
        const found = codeOf(match[2], origin);
        if (!found || seen.has(found.id)) continue;
        const snippet = html.slice(Math.max(0, match.index - 400), Math.min(html.length, match.index + match[0].length + 600));
        if (!grouped.has(found.id)) grouped.set(found.id, []);
        grouped.get(found.id).push(snippet);
    }
    for (const [, snippets] of grouped) {
        const item = card(snippets.join('\n'), origin);
        if (!item || seen.has(item.vod_id)) continue;
        seen.add(item.vod_id);
        out.push(item);
    }
    return out;
}

function listing(category, pageNumber, keyword) {
    let base;
    if (keyword) base = config.baseUrl + '/search/' + encodeURIComponent(keyword);
    else if (category === 'home' || !category) base = config.baseUrl;
    else base = config.baseUrl + '/' + String(category).replace(/^\/+|\/+$/g, '');
    const query = [];
    if (pageNumber > 1) query.push('page=' + pageNumber);
    const url = base + (query.length ? (base.includes('?') ? '&' : '?') + query.join('&') : '');
    let html = fetchHtml(url, { notFoundAsEmpty: pageNumber > 1 });
    if (!html && pageNumber === 1 && /^\/dm\d+\//i.test(config.basePath)) {
        html = fetchHtml(config.origin + '/' + config.lang + (keyword ? '/search/' + encodeURIComponent(keyword) : (category ? '/' + category : '')), { notFoundAsEmpty: true });
    }
    const list = cards(html, config.origin);
    const next = pageNumber + 1;
    const more = !!html && list.length > 0 && (new RegExp('[?&]page=' + next + '(?:[&#"\']|$)', 'i').test(html) || /rel=["\']next["\']/i.test(html) || !/[?&]page=\d+/i.test(html));
    return { list, page: pageNumber, pagecount: more ? next : pageNumber, limit: 30, total: more ? next * 30 : pageNumber * 30 };
}

// Dean Edwards packer: eval(function(p,a,c,k,e,d){…}('…',radix,count,'word|word|…'.split('|'),0,{}))
function unpack(html) {
    const chunks = [];
    const packer = /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\(\s*(['"])([\s\S]*?)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])([\s\S]*?)\5\.split\(['"]\|['"]\)/g;
    let match;
    while ((match = packer.exec(html)) !== null) {
        try {
            const payload = match[2].replace(/\\'/g, "'").replace(/\\"/g, '"');
            const radix = parseInt(match[3], 10), count = parseInt(match[4], 10), table = match[6].split('|');
            if (!radix || !count || !table.length) continue;
            const encode = (value, base) => {
                const alphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
                const head = value < base ? '' : encode(Math.floor(value / base), base);
                const rest = value % base;
                return head + (rest > 35 ? String.fromCharCode(rest + 29) : alphabet.charAt(rest));
            };
            const dict = new Map();
            for (let i = count - 1; i >= 0; i--) dict.set(encode(i, radix), table[i] || encode(i, radix));
            chunks.push(payload.replace(/\b\w+\b/g, word => dict.has(word) ? dict.get(word) : word));
        } catch { /* ignore a payload that is not the packer's */ }
    }
    return chunks.join('\n');
}

function streams(html) {
    const out = [], seen = new Set();
    const add = (id, name, url) => {
        const cleaned = String(url || '').replace(/\\\//g, '/').replace(/\\u0026/gi, '&').trim();
        if (!/^https?:\/\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)?$/i.test(cleaned) || seen.has(cleaned)) return;
        seen.add(cleaned);
        out.push({ id, name, url: cleaned });
    };
    const combined = unpack(html) + '\n' + String(html || '');
    const direct = /(https?:\\?\/\\?\/[^\s"'<>\\]+\.m3u8(?:\?[^\s"'<>\\]*)?)/gi;
    let match;
    while ((match = direct.exec(combined)) !== null) {
        const url = match[1].replace(/\\\//g, '/');
        if (/playlist\.m3u8/i.test(url)) add('auto', '自动 (Master HLS)', url);
        else if (/1080p|1920x1080/i.test(url)) add('1080p', '1080p 高清', url);
        else if (/720p|1280x720/i.test(url)) add('720p', '720p 清晰', url);
        else if (/480p|842x480|854x480/i.test(url)) add('480p', '480p 流畅', url);
        else if (/360p|640x360/i.test(url)) add('360p', '360p 极速', url);
        else add('stream-' + (out.length + 1), '默认线路', url);
    }
    const uuids = [];
    const seenUuids = new Set();
    const take = value => {
        const lower = String(value || '').toLowerCase();
        if (/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(lower) && !seenUuids.has(lower)) {
            seenUuids.add(lower);
            uuids.push(lower);
        }
    };
    for (const pattern of [
        /surrit\.com[\\/]+([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/gi,
        /fourhoi\.com[\\/]+([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/gi,
        /\b([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\b/gi,
    ]) {
        while ((match = pattern.exec(combined)) !== null) take(match[1]);
    }
    if (uuids.length) {
        const uuid = uuids[0];
        add('auto', '自动 (Master HLS)', 'https://surrit.com/' + uuid + '/playlist.m3u8');
        add('1080p', '1080p 高清', 'https://surrit.com/' + uuid + '/1080p/video.m3u8');
        add('720p', '720p 清晰', 'https://surrit.com/' + uuid + '/720p/video.m3u8');
        add('480p', '480p 流畅', 'https://surrit.com/' + uuid + '/480p/video.m3u8');
        add('360p', '360p 极速', 'https://surrit.com/' + uuid + '/360p/video.m3u8');
    }
    return out;
}

function videoPage(code, refresh) {
    return config.baseUrl + '/' + encodeURIComponent(code);
}

// The HLS host (surrit.com) sits behind its own Cloudflare firewall rule, so an address that the page names may
// still answer 403 to this network. A playlist reads back as `#EXTM3U`; anything else means the player would fail.
// Only a working address is remembered: a refusal is retried next time, since the block can lift.
function streamUsable(url) {
    const key = 'stream:' + md5(url).slice(0, 24);
    if (saved.get(key) === 'ok') return true;
    try {
        const response = globalThis.req(url, {
            headers: { 'User-Agent': userAgent(), Accept: '*/*', Referer: config.origin + '/', Origin: config.origin },
            timeout: 15000,
        });
        const code = response ? response.code : 0;
        const body = response && typeof response.content === 'string' ? response.content : '';
        const usable = code >= 200 && code < 300 && /#EXTM3U/i.test(body);
        if (usable) saved.set(key, 'ok');
        return usable;
    } catch {
        return false;
    }
}

export default {
    init(ext) {
        settings = parseExt(ext);
        config = siteConfig();
    },

    home() {
        const first = listing('new', 1);
        return JSON.stringify({
            class: CATEGORIES.map(entry => ({ type_id: entry.type_id, type_name: entry.type_name })),
            list: first.list,
        });
    },

    homeVod() {
        return JSON.stringify({ list: listing('new', 1).list });
    },

    category(tid, pg) {
        const pageNumber = Math.max(1, Number(pg) || 1);
        return JSON.stringify(listing(String(tid || 'new'), pageNumber));
    },

    search(keyword, quick, pg) {
        const query = String(keyword || '').trim();
        if (!query) return JSON.stringify({ list: [] });
        const pageNumber = Math.max(1, Number(pg) || 1);
        return JSON.stringify(listing('new', pageNumber, query));
    },

    detail(id) {
        const code = String(id || '').trim().toLowerCase();
        if (!/^[a-zA-Z0-9_-]{3,120}$/.test(code)) throw new Error('内容不存在');
        let html = fetchHtml(videoPage(code, false), { notFoundAsEmpty: true });
        if (!html && /^\/dm\d+\//i.test(config.basePath)) {
            html = fetchHtml(config.origin + '/' + config.lang + '/' + encodeURIComponent(code));
        } else if (!html) {
            throw new Error('请求的内容不存在');
        }
        const $ = parseHTML(html);
        const title = clean($('h1').first().text() || $("meta[property='og:title']").attr('content')).replace(/\s*[-|]\s*MissAV.*$/i, '').trim();
        const result = { vod_id: code, vod_name: (title || code.toUpperCase()).slice(0, 240), vod_year: '', vod_area: '', vod_actor: '', vod_director: '' };
        let poster = posterUrl(absolute($("meta[property='og:image']").attr('content'), config.origin + '/')) || posterUrl(absolute($('video[poster]').attr('poster'), config.origin + '/'));
        if (!poster) poster = COVER + '/' + code + '/cover.jpg';
        result.vod_pic = bigCover(poster);
        const summary = [];
        const description = clean($("meta[property='og:description']").attr('content') || $("meta[name='description']").attr('content'));
        if (description) summary.push(description);
        $('.text-secondary').each((i, element) => {
            const line = clean($(element).text());
            if (line && line.length <= 200 && /发行日期|番號|番号|女优|女優|演员|類型|类型|片商|標籤|标签|Release date|Code|Actress|Genre|Maker|Label/i.test(line)) summary.push(line);
        });
        if (summary.length) result.vod_content = summary.join('\n\n').slice(0, 65536);
        result.vod_play_from = '默认线路';
        result.vod_play_url = '正片$' + code;
        return JSON.stringify({ list: [result] });
    },

    play(flag, id) {
        const code = String(id || '').trim().toLowerCase();
        if (!/^[a-zA-Z0-9_-]{3,120}$/.test(code)) return JSON.stringify({ parse: 0, url: '' });
        const page = videoPage(code, true);
        let html = '';
        try { html = fetchHtml(page, { notFoundAsEmpty: true }); } catch { html = ''; }
        if (!html && /^\/dm\d+\//i.test(config.basePath)) {
            try { html = fetchHtml(config.origin + '/' + config.lang + '/' + encodeURIComponent(code)); } catch { html = ''; }
        }
        const found = html ? streams(html) : [];
        // 清晰度：默认取最高。settings.quality 可以指定 auto/1080p/720p/480p/360p。
        // 之前的写法只把「指定的那一档」排到最前，其余保持原顺序，而 surrit 的地址是按
        // 1080p→720p→480p→360p 顺序加进来的，只有 auto（master playlist）会排在第一个，
        // 结果默认播的往往是 master 而不是最高码率那一档。这里改成按清晰度显式排序。
        const rank = { '1080p': 5, '720p': 4, '480p': 3, '360p': 2, 'auto': 1 };
        const preferred = String(settings.quality || '1080p').toLowerCase();
        if (preferred === 'auto') {
            // 明确要 auto 时才用 master playlist；否则一律按最高清晰度挑。
            const master = found.find(item => item.id === 'auto');
            if (master) found.unshift(...found.splice(found.indexOf(master), 1));
        } else if (rank[preferred] !== undefined) {
            found.sort((a, b) => (rank[b.id] || 0) - (rank[a.id] || 0));
        }
        // An address the stream host itself refuses is no better than none: the page is the only usable answer.
        // 逐个试：最高档在本网络取不到时退到下一档，而不是整条播放失败。
        for (const candidate of found) {
            if (!streamUsable(candidate.url)) continue;
            return JSON.stringify({
                parse: 0,
                url: candidate.url,
                header: JSON.stringify({ 'User-Agent': userAgent(), Referer: config.origin + '/', Origin: config.origin }),
                playUrl: '',
            });
        }
        // No address in the page: hand the page itself to the app, whose browser can pass the challenge and
        // whose player then reads the stream the page sets up. tvOS has no browser and reports its own error.
        return JSON.stringify({ parse: 1, url: page });
    },
};

function parseExt(ext) {
    try {
        const value = JSON.parse(String(ext || '{}'));
        return value && typeof value === 'object' ? value : {};
    } catch {
        return {};
    }
}
