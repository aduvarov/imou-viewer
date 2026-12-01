import { Kind, kindNames, localTime, localListTime } from './gallery-query';

const styles = `
:root{color-scheme:dark;--bg:#0e1519;--panel:#172127;--line:#34454c;--text:#f0f6f5;--muted:#adbec0;--accent:#9ae5cc}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 "Inter",system-ui,sans-serif}
main{max-width:1200px;margin:auto;padding:32px clamp(16px,4vw,48px) 56px}h1,h2,p,figure{margin:0}
h1{font-size:clamp(30px,6vw,52px);line-height:1.08;letter-spacing:-.045em}
header{margin-bottom:28px}a{color:var(--accent)}
a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.feed-header{position:sticky;top:0;z-index:1;margin:0;background:var(--bg);border-bottom:1px solid var(--line)}
.feed-toolbar{max-width:1200px;margin:auto;padding:8px clamp(16px,4vw,48px);display:flex;align-items:center;justify-content:space-between;gap:12px}
.feed-toolbar h1{font-size:clamp(19px,4vw,24px);letter-spacing:-.025em}
.filter-toggle>summary{display:flex;align-items:center;gap:8px;min-height:44px;padding:0 12px;border:1px solid var(--line);
border-radius:8px;color:var(--text);background:var(--panel);font-size:.9rem;font-weight:600;cursor:pointer;white-space:nowrap;list-style:none}
.filter-toggle>summary::-webkit-details-marker{display:none}
.filter-toggle[open]>summary,.filter-toggle.has-filters>summary{border-color:var(--accent);color:var(--accent)}
.filter-count{min-width:1.4em;padding:0 4px;border-radius:4px;background:var(--accent);color:#10241d;text-align:center;font-size:.75rem}
.filters{position:absolute;top:calc(100% + 6px);right:max(clamp(16px,4vw,48px),calc((100% - 1200px) / 2 + 48px));
width:min(392px,calc(100% - 32px));max-height:65vh;max-height:65dvh;overflow:auto;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));
gap:12px;padding:14px;background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:0 10px 22px #0006}
.filter-actions{display:flex;align-items:center;gap:14px;grid-column:1/-1}.filter-actions>a{display:inline-grid;place-items:center;min-height:44px}
label{display:grid;gap:4px;min-width:0;font-size:.84rem;color:var(--muted)}
select,input,button{width:100%;min-width:0;min-height:44px;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--text);font:inherit;font-size:16px}
button{background:var(--accent);color:#10241d;font-weight:700;cursor:pointer}
.feed{padding-top:12px}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.card,figure,.empty{border:1px solid var(--line);border-radius:12px;background:var(--panel)}
.card{display:grid;grid-template-columns:clamp(84px,25vw,128px) minmax(0,1fr);align-items:center;gap:12px;
padding:7px;text-decoration:none;color:inherit}
.card:hover{border-color:var(--accent)}.card h2{font-size:.93rem;line-height:1.2;overflow-wrap:anywhere}.copy{padding-right:4px}
.image{display:grid;place-items:center;aspect-ratio:16/9;background:#0b1114;color:var(--muted);overflow:hidden}
.card .image{border-radius:6px;font-size:.72rem;text-align:center}
.image img{display:block;width:100%;height:100%;min-height:0;object-fit:cover}
.series{gap:16px}.series figure{overflow:hidden;border-radius:14px}.series .image img{object-fit:contain}figcaption,.empty{padding:14px 16px}
time,.note{display:block;color:var(--muted);font-size:.88rem}.note{margin:6px 0 16px}.card time{font-size:.76rem;font-variant-numeric:tabular-nums}
.tags{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}.card .tags{gap:4px;margin:4px 0}
.tag{padding:2px 8px;border-radius:5px;font-size:.8rem;color:#c7f4e5;background:#243c36}.card .tag{padding:1px 7px;border-radius:4px;font-size:.75rem}
nav{margin-top:18px}.back{display:inline-block;margin-bottom:14px}.empty{color:var(--muted)}
@media(max-width:700px){.feed .grid{grid-template-columns:1fr}}
@media(max-width:550px){main{padding-top:24px}.feed{padding-top:10px}.series{grid-template-columns:1fr}}
@media(max-width:360px){.filters{grid-template-columns:1fr}.card{gap:8px}}
`;

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

function page(title: string, content: string, header = '', mainClass = '') {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)} · Imou</title><style>${styles}</style></head><body>${header}<main class="${mainClass}">${content}</main></body></html>`;
}

function time(date: Date, compact = false) {
  return `<time datetime="${date.toISOString()}">${escapeHtml(compact ? localListTime(date) : localTime(date))}</time>`;
}

function tags(kinds: Kind[]) {
  return `<div class="tags">${kinds.map(k => `<span class="tag">${kindNames[k]}</span>`).join('')}</div>`;
}

function image(id: number, alt: string) {
  return `<img loading="lazy" width="640" height="360" src="/snapshots/${id}" alt="${escapeHtml(alt)}">`;
}

export interface Card {
  id: number;
  camera: string;
  occurredAt: Date;
  kinds: Kind[];
  previewId?: number;
}

export function feedPage(cards: Card[], cameras: { key: string; name: string }[],
                         filters: { camera: string; type: string; from: string; to: string }, next?: string) {
  const option = (value: string, label: string, selected: string) =>
    `<option value="${escapeHtml(value)}"${selected === value ? ' selected' : ''}>${escapeHtml(label)}</option>`;
  const active = Number(Boolean(filters.camera)) + Number(Boolean(filters.type)) + Number(Boolean(filters.from || filters.to));
  const header = `<header class="feed-header"><div class="feed-toolbar"><h1>Архив тревог</h1>
    <details class="filter-toggle${active ? ' has-filters' : ''}">
      <summary>Фильтры${active ? `<span class="filter-count" aria-label="Активных фильтров: ${active}">${active}</span>` : ''}</summary>
    <form class="filters" method="get" action="/">
      <label>Камера<select name="camera">${option('', 'Все камеры', filters.camera)}${cameras.map(c => option(c.key, c.name, filters.camera)).join('')}</select></label>
      <label>Детектор<select name="type">${option('', 'Все детекторы', filters.type)}${Object.entries(kindNames).map(([k, v]) => option(k, v, filters.type)).join('')}</select></label>
      <label>С даты<input type="date" name="from" value="${escapeHtml(filters.from)}"></label>
      <label>По дату<input type="date" name="to" value="${escapeHtml(filters.to)}"></label>
      <div class="filter-actions"><button type="submit">Показать</button>${active ? '<a href="/">Сбросить</a>' : ''}</div>
    </form></details></div></header>`;
  return page('Архив тревог', `${cards.length ? `<div class="grid">${cards.map(card => `<a class="card" href="/events/${card.id}">
      <div class="image">${card.previewId ? image(card.previewId, 'Кадр тревоги') : 'Кадра нет'}</div>
      <div class="copy"><h2>${escapeHtml(card.camera)}</h2>${tags(card.kinds)}${time(card.occurredAt, true)}</div></a>`).join('')}</div>`
      : '<p class="empty">По выбранным фильтрам тревог нет.</p>'}
    ${next ? `<nav aria-label="Страницы архива"><a href="${escapeHtml(next)}">Более ранние тревоги</a></nav>` : ''}`, header, 'feed');
}

export function eventPage(card: Card, frames: { id: number; source: string; at: Date }[], note: string) {
  return page(card.camera, `<a class="back" href="/">← К архиву</a>
    <header><h1>${escapeHtml(card.camera)}</h1>${tags(card.kinds)}${time(card.occurredAt)}</header>
    ${note ? `<p class="note">${escapeHtml(note)}</p>` : ''}
    ${frames.length ? `<div class="grid series">${frames.map(frame => `<figure>
      <a class="image" href="/snapshots/${frame.id}">${image(frame.id, frame.source)}</a>
      <figcaption>${escapeHtml(frame.source)}${time(frame.at)}</figcaption></figure>`).join('')}</div>`
      : '<p class="empty">Снимков для этой тревоги пока нет.</p>'}`);
}
