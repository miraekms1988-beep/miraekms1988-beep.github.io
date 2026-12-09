/* 주간 채권동향 - 프론트엔드
 *
 * 글 본문과 목록 메타데이터는 모두 암호화된 상태로 저장된다.
 * (PBKDF2-SHA256 -> AES-256-CBC, encrypt-then-HMAC-SHA256)
 * 비밀번호가 없으면 서버에서 파일을 직접 받아도 내용을 읽을 수 없다.
 *
 * crypto.subtle 은 보안 컨텍스트에서만 동작한다. file:// 로 열면 실패하므로
 * 반드시 serve.ps1(http://localhost) 또는 HTTPS 로 접근할 것.
 */
'use strict';

const POSTS_DIR = 'posts';
const STORAGE_KEY = 'bw.pw';
const THEME_KEY = 'bw.theme';

// 구독 신청을 받는 곳. 이 사이트는 정적 호스팅이라 폼 제출을 받을 수 없어
// 구글 Apps Script 웹 앱을 접수처로 쓴다. 만드는 법은 docs/signup-setup.md.
// 이 주소는 소스 보기로 누구나 읽을 수 있다. 그래도 되는 이유는
// 이 창구가 '접수'만 하기 때문이다. 명부를 돌려주는 쪽은 키를 따로 확인한다.
// 비어 있으면 잠금화면에 신청 버튼이 나오지 않는다.
const SIGNUP_URL = 'https://script.google.com/macros/s/AKfycbxWgN0pXVPbzgxkER8CJxPPrNefC046e-Z_TfP6eeT8PNc5Ll-vEWFa4o_TCZjI9nvJ/exec';

// 작성자 정보. 이름·소속·연락처는 개인정보라 이 파일에 적어두지 않는다.
// 여기 적으면 정적 호스팅에서 소스 보기만으로 누구나 읽을 수 있다.
// 실제 값은 posts/author.enc.json 에 암호문으로 있고, 잠금해제 때 채워진다.
// 내용을 바꾸려면 data/author.json 을 고치고 다시 발행하면 된다.
let AUTHOR = { name: '', title: '', org: '', team: '', cert: '', tel: '', email: '' };

const els = {
  lock: document.getElementById('lock'),
  lockForm: document.getElementById('lock-form'),
  pw: document.getElementById('pw'),
  remember: document.getElementById('remember'),
  unlockBtn: document.getElementById('unlock-btn'),
  lockError: document.getElementById('lock-error'),
  app: document.getElementById('app'),
  view: document.getElementById('view'),
  progress: document.getElementById('progress'),
  backBtn: document.getElementById('back-btn'),
  brand: document.getElementById('brand'),
  themeBtn: document.getElementById('theme-btn'),
  lockBtn: document.getElementById('lock-btn'),
  toast: document.getElementById('toast'),
  footId: document.getElementById('foot-id'),
  signupOpen: document.getElementById('signup-open'),
  promo: document.getElementById('promo'),
  promoCta: document.getElementById('promo-cta'),
  signupForm: document.getElementById('signup-form'),
  signupBtn: document.getElementById('signup-btn'),
  signupError: document.getElementById('signup-error'),
  signupCancel: document.getElementById('signup-cancel'),
  signupDone: document.getElementById('signup-done'),
  signupBack: document.getElementById('signup-back'),
};

// 푸터의 작성자 줄. 잠금해제로 AUTHOR 가 채워진 뒤에만 그린다.
function renderFoot() {
  if (!els.footId) return;
  if (!AUTHOR.name) { els.footId.innerHTML = ''; return; }
  els.footId.innerHTML =
    `<strong>${escapeHtml(AUTHOR.name)}</strong> ${escapeHtml(AUTHOR.title)}`
    + (AUTHOR.cert ? ` · ${escapeHtml(AUTHOR.cert)}` : '')
    + `<br>${escapeHtml(AUTHOR.org)} ${escapeHtml(AUTHOR.team)}`
    + (AUTHOR.email ? `<br>${escapeHtml(AUTHOR.email)}` : '')
    + (AUTHOR.tel ? `<br>${escapeHtml(AUTHOR.tel)}` : '');
}

const state = {
  manifest: null,
  // 시행사·기타 구독자는 전단채 표가 빠진 축소판을 본다. 비밀번호가
  // 어느 쪽인지로 갈린다 (posts/*.lite.enc.json).
  lite: false,
  keys: null,
  index: [],
  // 상시로 두는 것들. 글과 달리 등급 구분이 없어 축소판에도 그대로 나간다.
  banner: [],   // 상단에 늘 떠 있는 지표 (COFIX 신잔액 / CD 91일 / CP 91일)
  policy: [],   // 부동산 제도 (data\policy.json -> 전용 서식으로 그린다)
  pages: [],    // 마크다운 탭 (용어 노트)
  latest: null,        // 전일 기준 최신 표 (표 위 스위치가 쓴다)
  postIssuance: null,  // 지금 연 글의 발행내역 상세. 표를 되돌릴 때 다시 단다.
  updated: '',    // 파이프라인이 마지막으로 돈 시각 (KST 표기용)
  updatedAt: '',  // 같은 시각의 UTC 원본. 신선도 계산은 이걸로 한다.
  tab: 'posts',
  cache: new Map(),
  issCache: new Map(),
  chart: null,
};

/* ================= 유틸 ================= */

const textEnc = new TextEncoder();
const textDec = new TextDecoder();

function b64ToBytes(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// 사이트 이름. PF 레이더를 앞에 세운다 (2026-11-04). 첫 칸 이름표는 그대로 '주간 채권동향'.
const SITE_NAME = 'PF 레이더 · 주간 채권동향';

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

let toastTimer = null;
function toast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2400);
}

/* ================= 암호 ================= */

async function deriveKeys(password, saltB64, iterations) {
  const base = await crypto.subtle.importKey(
    'raw', textEnc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: b64ToBytes(saltB64), iterations, hash: 'SHA-256' },
    base, 512);
  const raw = new Uint8Array(bits);
  return {
    aes: await crypto.subtle.importKey('raw', raw.slice(0, 32), { name: 'AES-CBC' }, false, ['decrypt']),
    mac: await crypto.subtle.importKey('raw', raw.slice(32, 64), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']),
  };
}

// 봉투 = { iv, ct, mac }. MAC 은 (iv || ct) 에 대해 계산돼 있다.
async function openEnvelope(keys, env) {
  const iv = b64ToBytes(env.iv);
  const ct = b64ToBytes(env.ct);
  const mac = b64ToBytes(env.mac);

  const signed = new Uint8Array(iv.length + ct.length);
  signed.set(iv, 0);
  signed.set(ct, iv.length);

  const valid = await crypto.subtle.verify('HMAC', keys.mac, mac, signed);
  if (!valid) throw new Error('AUTH_FAILED');

  const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, keys.aes, ct);
  return textDec.decode(plain);
}

// manifest 의 발행 시각을 쿼리로 붙여 캐시를 건너뛴다.
// 이게 없으면 발행 직후에도 서비스워커가 옛 글을 돌려줄 수 있다.
async function fetchJson(path, versioned = true) {
  const v = versioned && state.manifest && state.manifest.updated ? `?v=${state.manifest.updated}` : '';
  const res = await fetch(path + v, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

/* ================= 마크다운 ================= */

// 마크다운 본문에 나타날 일이 없는 제어문자를 자리표시자로 쓴다.
const PH_BRK_L = '\u0011';
const PH_BRK_R = '\u0012';
const PH_CODE_L = '\u0013';
const PH_CODE_R = '\u0014';

function renderInline(src) {
  // 초안 생성기가 기사 제목의 대괄호를 \[ \] 로 escape 해서 넣는다.
  // 링크 문법으로 오인되지 않도록 먼저 자리표시자로 빼둔다.
  let s = src.replace(/\\\[/g, PH_BRK_L).replace(/\\\]/g, PH_BRK_R);

  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(c);
    return PH_CODE_L + (codes.length - 1) + PH_CODE_R;
  });

  s = escapeHtml(s);

  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, href) => {
    const safe = /^(https?:|mailto:|#|\/)/i.test(href) ? href : '#';
    const ext = /^https?:/i.test(safe) ? ' target="_blank" rel="noopener noreferrer"' : '';
    return `<a href="${safe}"${ext}>${text}</a>`;
  });

  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])_([^_]+)_(?=[\s.,)]|$)/g, '$1<em>$2</em>');

  s = s.replace(new RegExp(PH_CODE_L + '(\\d+)' + PH_CODE_R, 'g'),
    (_, i) => `<code>${escapeHtml(codes[+i])}</code>`);

  return s.split(PH_BRK_L).join('[').split(PH_BRK_R).join(']');
}
function renderTable(rows) {
  const cells = (line) => line.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const head = cells(rows[0]);
  const aligns = cells(rows[1]).map((c) => (c.endsWith(':') && !c.startsWith(':') ? ' class="num"' : ''));

  // 셀 내용을 세 가지로 나눠 그린다.
  //   "4.064 (-0.031)"  값 + 증감  -> 증감을 아랫줄에 작게, 부호에 따라 색
  //   "-0.031"          증감만     -> 색만
  //   그 외                        -> 그대로
  const signOf = (t) => (/^\+/.test(t) ? 'up' : /^-/.test(t) ? 'down' : '');

  const renderCell = (raw, isNum) => {
    const t = raw.trim();
    if (!isNum) return `<td>${renderInline(t)}</td>`;

    // 값 부분에 "2.85~3.30~3.65" 같은 범위가 오는 표도 있다
    const pair = t.match(/^([\d.,~]+)\s*\(([+-]?[\d.,]+)\)$/);
    if (pair) {
      const s = signOf(pair[2]);
      return `<td class="num"><span class="v">${pair[1]}</span>` +
             `<span class="d ${s}">${pair[2]}</span></td>`;
    }
    const s = signOf(t);
    return `<td class="num${s ? ' ' + s : ''}">${renderInline(t)}</td>`;
  };

  // 기관·시공사 이름 칸(7·8열 표의 셋째 칸)은 한 줄로 둔다. 'IPARK현대산업개발'
  // 처럼 영문 머리에 긴 한글이 붙은 이름만 둘로 나눈다 - 이것 하나 때문에 칸 전체
  // 글자를 줄이지 않으려고. 표를 '최신'으로 갈아 끼워도 유지되도록 여기서 그린다.
  const nameCol = head.length === 7 || head.length === 8 ? 2 : -1;
  const renderName = (raw) => {
    const t = raw.trim();
    const m = t.match(/^([A-Za-z&]{2,})([가-힣][가-힣A-Za-z]{3,})$/);
    if (m && t.length >= 9) return `<td class="two">${escapeHtml(m[1])}<br>${escapeHtml(m[2])}</td>`;
    return renderCell(raw, false);
  };

  // 열 개수를 남겨둔다. 좁은 화면에서 넓은 표만 골라 줄이려면 CSS 쪽에
  // 열이 몇 개인지 알려줄 방법이 있어야 한다.
  let html = `<div class="table-wrap" data-cols="${head.length}"><table><thead><tr>`;
  head.forEach((c, i) => { html += `<th${aligns[i] || ''}>${renderInline(c)}</th>`; });
  html += '</tr></thead><tbody>';
  for (let i = 2; i < rows.length; i++) {
    // --i: 표가 화면에 들어올 때 행을 위에서부터 차례로 띄우는 순번 (styles.css)
    html += `<tr style="--i:${i - 2}">`;
    cells(rows[i]).forEach((c, j) => {
      html += j === nameCol && !aligns[j] ? renderName(c) : renderCell(c, !!aligns[j]);
    });
    html += '</tr>';
  }
  return html + '</tbody></table></div>';
}

function renderMarkdown(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let para = [];
  let list = null;      // { type: 'ul'|'ol', items: [] }
  let quote = null;     // string[]
  let notes = null;     // string[] - 표 아래 출처·단서 줄

  const flushPara = () => {
    if (para.length) { out.push(`<p>${renderInline(para.join(' '))}</p>`); para = []; }
  };
  const flushList = () => {
    if (list) {
      out.push(`<${list.type}>${list.items.map((i) => `<li>${renderInline(i)}</li>`).join('')}</${list.type}>`);
      list = null;
    }
  };
  const flushQuote = () => {
    if (quote) {
      out.push(`<blockquote>${quote.map((q) => `<p>${renderInline(q)}</p>`).join('')}</blockquote>`);
      quote = null;
    }
  };
  // "_증감은 … 대비. 자료: …_" 처럼 한 줄 전체가 기울임인 것은 본문이 아니라
  // 표에 딸린 주석이다. 본문과 같은 크기로 두면 시선을 뺏어서, 따로 모아
  // 작게 붙인다. 연달아 나오는 주석은 한 덩어리로 묶는다.
  const flushNotes = () => {
    if (notes) {
      out.push(`<div class="notes">${notes.map((n) => `<span>${renderInline(n)}</span>`).join('')}</div>`);
      notes = null;
    }
  };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); flushNotes(); };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) { flushAll(); continue; }

    // 금리 추이 차트 자리 (초안의 ::chart:: 줄)
    if (trimmed === '::chart::') { flushAll(); out.push('<div data-chart="rates"></div>'); continue; }

    // 표: 헤더 다음 줄이 구분선이어야 한다
    if (trimmed.startsWith('|') && /^\|[\s:|-]+\|$/.test((lines[i + 1] || '').trim())) {
      flushAll();
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(lines[i++].trim());
      i--;
      out.push(renderTable(rows));
      continue;
    }

    // 줄 전체가 _…_ 이면 주석으로 본다 (밑줄표시가 중간에만 있는 문장은 제외)
    const note = trimmed.match(/^_([^_].*[^_])_$/);
    if (note) {
      flushPara(); flushList(); flushQuote();
      (notes = notes || []).push(note[1]);
      continue;
    }

    const h = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (h) { flushAll(); const lv = h[1].length; out.push(`<h${lv}>${renderInline(h[2])}</h${lv}>`); continue; }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) { flushAll(); out.push('<hr>'); continue; }

    if (trimmed.startsWith('>')) {
      flushPara(); flushList();
      (quote = quote || []).push(trimmed.replace(/^>\s?/, ''));
      continue;
    }

    const ul = trimmed.match(/^[-*]\s+(.*)$/);
    const ol = trimmed.match(/^\d+\.\s+(.*)$/);
    if (ul || ol) {
      flushPara(); flushQuote();
      const type = ul ? 'ul' : 'ol';
      if (!list || list.type !== type) { flushList(); list = { type, items: [] }; }
      list.items.push((ul || ol)[1]);
      continue;
    }

    flushList(); flushQuote(); flushNotes();
    para.push(trimmed);
  }
  flushAll();

  return collapseSources(out.join('\n'));
}

// 참고 기사 절이 남아 있으면 접어둔다. (지금 양식에는 없지만 옛 글 호환용)
function collapseSources(html) {
  const marker = /<h2>([^<]*참고 기사[^<]*)<\/h2>/;
  const m = html.match(marker);
  if (!m) return html;
  const before = html.slice(0, m.index);
  const rest = html.slice(m.index + m[0].length);
  return `${before}<details><summary>${m[1]}</summary>${rest}</details>`;
}

/* ================= 금리 추이 차트 ================= */

const CHART_COLORS = ['#1d4ed8', '#d1343f', '#0f9d58', '#a855f7', '#f59e0b'];

// 의존성 없이 인라인 SVG 로 그린다. 값이 없는 날(null)은 선을 끊는다.
function renderChart(box, chart) {
  // 그릴 자리의 폭에 맞춰 그린다. 720 폭으로 그려 휴대폰에서 줄이면 글자가 깨알
  // 같아져서 옆으로 스크롤하게 해 두었는데, 그러면 왼쪽 세로축과 오른쪽 최근 구간을
  // 한 화면에 볼 수 없었다. 폭을 맞추면 글자 크기가 그대로이고 스크롤이 없다.
  // (.chart 의 좌우 여백 18px 씩을 뺀다. 자리를 아직 못 쟀으면 예전 크기로.)
  const avail = box.clientWidth ? box.clientWidth - 36 : 720;
  const W = Math.max(260, Math.min(720, Math.round(avail)));
  const H = Math.round(Math.min(300, Math.max(190, W * 0.62)));
  const pad = { t: 16, r: 12, b: 30, l: 46 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;

  const all = chart.series.flatMap((s) => s.data).filter((v) => typeof v === 'number');
  if (!all.length) { box.innerHTML = '<p class="chart-empty">금리 데이터가 없습니다.</p>'; return; }

  let min = Math.min(...all), max = Math.max(...all);
  const span = max - min || 1;
  min -= span * 0.12; max += span * 0.12;

  const n = chart.labels.length;
  const x = (i) => pad.l + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v) => pad.t + ih - ((v - min) / (max - min)) * ih;

  // 가로 눈금 5개
  let grid = '', ticks = '';
  for (let k = 0; k <= 4; k++) {
    const v = min + ((max - min) * k) / 4;
    const yy = y(v);
    grid += `<line x1="${pad.l}" y1="${yy.toFixed(1)}" x2="${W - pad.r}" y2="${yy.toFixed(1)}" class="c-grid"/>`;
    ticks += `<text x="${pad.l - 8}" y="${(yy + 4).toFixed(1)}" class="c-ylab">${v.toFixed(2)}</text>`;
  }

  // 날짜 라벨 (처음/중간/끝)
  const short = (d) => (d ? d.slice(5).replace('-', '/') : '');
  let xlab = '';
  [0, Math.floor((n - 1) / 2), n - 1].forEach((i, k) => {
    if (i < 0 || i >= n) return;
    const anchor = k === 0 ? 'start' : k === 2 ? 'end' : 'middle';
    xlab += `<text x="${x(i).toFixed(1)}" y="${H - 8}" class="c-xlab" text-anchor="${anchor}">${short(chart.labels[i])}</text>`;
  });

  let paths = '', dots = '';
  chart.series.forEach((s, si) => {
    const color = CHART_COLORS[si % CHART_COLORS.length];
    let d = '', pen = false;
    s.data.forEach((v, i) => {
      if (typeof v !== 'number') { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
      pen = true;
    });
    // pathLength=1: 화면에 들어올 때 선을 그리는 움직임을 길이와 상관없이 같은 값으로 건다
    if (d) paths += `<path class="c-line" pathLength="1" d="${d.trim()}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;

    // 마지막 값에 점 하나
    for (let i = s.data.length - 1; i >= 0; i--) {
      if (typeof s.data[i] === 'number') {
        dots += `<circle class="c-dot" cx="${x(i).toFixed(1)}" cy="${y(s.data[i]).toFixed(1)}" r="3.5" fill="${color}"/>`;
        break;
      }
    }
  });

  const legend = chart.series.map((s, si) => {
    const last = [...s.data].reverse().find((v) => typeof v === 'number');
    const color = CHART_COLORS[si % CHART_COLORS.length];
    return `<span class="c-item"><i style="background:${color}"></i>${escapeHtml(s.name)}
      <b>${last != null ? last.toFixed(3) : '-'}</b></span>`;
  }).join('');

  box.innerHTML = `
    <figure class="chart">
      <div class="chart-legend">${legend}</div>
      <div class="chart-scroll">
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img"
             aria-label="금리 추이 차트">
          ${grid}${paths}${dots}${ticks}${xlab}
        </svg>
      </div>
      <figcaption>최근 ${n}영업일 · 자료: 한국자산평가, 금융투자협회</figcaption>
    </figure>`;
}

// 차트 데이터는 전체 기간을 한 파일로 갖고 있다. 글마다 그 주까지만 잘라서
// 그려야 한다. 안 그러면 7월 글에 8월 금리가 섞여 표와 범례가 어긋난다.
function clipChart(chart, endDate) {
  if (!endDate) return chart;
  let last = -1;
  for (let i = 0; i < chart.labels.length; i++) {
    if (chart.labels[i] <= endDate) last = i; else break;
  }
  if (last < 0 || last === chart.labels.length - 1) return chart;
  return {
    labels: chart.labels.slice(0, last + 1),
    series: chart.series.map((s) => ({ name: s.name, data: s.data.slice(0, last + 1) })),
  };
}

async function mountCharts(root, postDate) {
  const boxes = root.querySelectorAll('[data-chart="rates"]');
  if (!boxes.length) return;

  if (!state.chart) {
    try {
      const env = await fetchJson(`${POSTS_DIR}/${encPath('rates.enc.json')}`);
      state.chart = JSON.parse(await openEnvelope(state.keys, env));
    } catch {
      boxes.forEach((b) => { b.innerHTML = '<p class="chart-empty">금리 데이터를 불러오지 못했습니다.</p>'; });
      return;
    }
  }

  // 글 날짜는 예고하는 주의 월요일이라, 정리 대상 주의 금요일은 사흘 전이다.
  // toISOString() 은 UTC 로 바꿔버려서 한국 시간대에서는 하루가 당겨진다.
  // 라벨이 로컬 날짜 문자열이므로 여기서도 로컬 기준으로 만들어야 맞는다.
  let cutoff = null;
  if (postDate) {
    const d = new Date(`${postDate}T00:00:00`);
    if (!isNaN(d)) {
      d.setDate(d.getDate() - 3);
      const p = (n) => String(n).padStart(2, '0');
      cutoff = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }
  }
  const data = clipChart(state.chart, cutoff);
  boxes.forEach((b) => renderChart(b, data));
}

/* ================= 서두 요약 ================= */

// 본문에서 그대로 옮겨온 문장들이라 새로 지어낸 말이 섞이지 않는다.
function renderDigest(d) {
  if (!d || !d.headline) return '';
  const points = (d.points || []).map((p) => `<li>${escapeHtml(p)}</li>`).join('');
  return `
    <aside class="digest">
      <div class="digest-label">요약</div>
      <p class="digest-lead">${escapeHtml(d.headline)}</p>
      ${points ? `<ul class="digest-points">${points}</ul>` : ''}
      ${d.ahead ? `<p class="digest-ahead">${escapeHtml(d.ahead)}</p>` : ''}
    </aside>`;
}

/* ================= SPC 발행내역 펼치기 ================= */

// 표의 SPC 칸은 "4곳" 처럼 숫자만 보여준다. 그게 어떤 건이었는지 궁금한 게
// 당연해서, 누르면 그 주 발행내역이 아래에 펼쳐지도록 한다.
// 데이터는 publish.ps1 이 글과 함께 내보낸 meta.issuance 에 들어 있다.
function fmtDate(d) {
  if (!d || d.length !== 8) return d || '';
  return `${+d.slice(4, 6)}/${+d.slice(6, 8)}`;
}

/* 억 단위로 줄인다. 원 단위 열두 자리는 눈으로 못 읽는다.
 * 100억을 넘으면 소수점을 버린다 - 437.7억에서 소수 한 자리가 주는 정보가
 * 없고, 5.0억처럼 작은 건에서만 자리가 쓸모 있다. */
function fmtAmount(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return '';
  const eok = n / 1e8;
  return (eok >= 100 ? Math.round(eok).toLocaleString() : eok.toFixed(1)) + '억';
}

/* 한 회차를 여러 매수자에게 쪼개 팔면서 금리가 갈린다. publish 쪽에서
 * 회차 단위로 묶어 금액 가중평균을 rate 로, 최저·최고를 rateMin/rateMax 로
 * 내보낸다. 대표값을 크게 보이고 갈린 폭은 아래에 작게 붙인다.
 *
 * 옛 글의 .iss.enc.json 에는 rateMin/rateMax 가 없다. 그때는 금리 하나만
 * 찍는다 - 없다고 화면이 비면 지난 글 목록이 통째로 망가진다. */
function fmtRateCell(d) {
  const w = Number(d.rate);
  const main = escapeHtml(isFinite(w) ? w.toFixed(3) : String(d.rate));
  const lo = Number(d.rateMin);
  const hi = Number(d.rateMax);
  if (!isFinite(lo) || !isFinite(hi) || hi - lo < 0.0005) return main;
  return `${main}<i>${lo.toFixed(3)}~${hi.toFixed(3)}</i>`;
}

/* 건수는 위의 기관별 표가 세는 단위(거래 건)와 같다. 한 줄이 몇 건을
 * 합친 것인지 보여야 "23건" 을 눌렀는데 열한 줄만 나오는 것이 설명된다. */
function fmtAmountCell(d) {
  const amt = escapeHtml(fmtAmount(d.amount));
  const n = Number(d.n);
  if (!isFinite(n) || n <= 1) return amt;
  return `${amt}<i>${n}건</i>`;
}

function issuanceRowsHtml(list) {
  const rows = list.map((d) => `
    <tr>
      <td>${escapeHtml(d.spc)}</td>
      <td class="num">${fmtRateCell(d)}</td>
      <td class="num">${fmtAmountCell(d)}</td>
      <td class="num">${escapeHtml(String(d.days))}일</td>
      <td>${fmtDate(d.issued)}~${fmtDate(d.maturity)}</td>
      <td>${escapeHtml(d.trade)}</td>
      <td>${escapeHtml(d.kind || '')}</td>
    </tr>`).join('');
  // 대표 금리는 100억 이상 물량 중 최고 금리다(quotes-lib Get-IssuanceDetail).
  // 휴대폰에서는 머리글을 숨기므로 무엇을 보는지 한 줄로 적어 둔다.
  return `
    <div class="spc-detail">
      <p class="spc-note">금리 = 100억 이상 물량 중 최고 · 작은 글씨는 전체 최저~최고 · 최신 발행순</p>
      <table class="spc-table">
        <thead><tr><th>SPC</th><th class="num">상단 금리</th><th class="num">금액</th><th class="num">잔존</th><th>발행~만기</th><th>거래</th><th>구분</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

// 표 종류를 머리글로 판별한다. '매입확약'이면 증권사(fin), '시공사'면 건설사(con).
function mountSpcToggles(root, issuance) {
  if (!issuance) return;

  // 글 전체(.prose 안)로도, 표 하나(.table-wrap)로도 부를 수 있어야 한다.
  // 표를 바꿔 끼운 뒤 그 표에만 다시 달기 때문이다. 머리글 이름으로
  // 거르므로 다른 표가 섞여 들어와도 그냥 지나간다.
  root.querySelectorAll('table').forEach((table) => {
    const head = [...table.rows[0].cells].map((c) => c.textContent.trim());
    const roleIdx = head.findIndex((h) => h === '매입확약' || h === '시공사');
    // 펼치기 버튼은 '건수' 칸에 단다. SPC 곳수보다 거래 건수 쪽이
    // "이만큼 있다 -> 눌러서 본다" 는 흐름에 더 자연스럽다.
    const countIdx = head.findIndex((h) => h === '건수');
    if (roleIdx < 0 || countIdx < 0) return;
    const role = head[roleIdx] === '시공사' ? 'con' : 'fin';

    [...table.tBodies[0].rows].forEach((tr) => {
      const name = tr.cells[roleIdx] ? tr.cells[roleIdx].textContent.trim() : '';
      const cell = tr.cells[countIdx];
      if (!name || !cell) return;
      const list = issuance[`${role}|${name}`];
      if (!list || !list.length) return;

      cell.innerHTML = `<button class="spc-btn" type="button">${cell.textContent.trim()}</button>`;
      cell.querySelector('.spc-btn').addEventListener('click', () => {
        const next = tr.nextElementSibling;
        if (next && next.classList.contains('spc-row')) { next.remove(); cell.querySelector('.spc-btn').classList.remove('open'); return; }
        const detail = document.createElement('tr');
        detail.className = 'spc-row';
        detail.innerHTML = `<td colspan="${tr.cells.length}">${issuanceRowsHtml(list)}</td>`;
        tr.after(detail);
        cell.querySelector('.spc-btn').classList.add('open');
      });
    });
  });
}

/* ================= 이번 주 이벤트 ================= */

function renderEvents(events) {
  if (!events || !events.length) return '';
  // 관련 기사는 발행 시점에 없다. 이벤트가 아직 안 일어났기 때문이다.
  // 주중에 update-events.ps1 이 채운 파일을 따로 받아 mountEventArticles 가 붙인다.
  // 자리로 찾는다. when 으로 찾으면 안 된다 — 같은 날 이벤트가 둘이면
  // ('13일 PPI', '13일 총재 발언') 둘 다 첫 번째에 붙는다.
  const items = events.map((ev, i) => `
      <li class="ev" data-idx="${i}">
        <div class="ev-head"><span class="ev-when">${escapeHtml(ev.when)}</span></div>
        <p class="ev-text">${escapeHtml(ev.text)}</p>
      </li>`).join('');
  return `
    <section class="events">
      <h2>이번 주 이벤트</h2>
      <ul class="ev-list">${items}</ul>
    </section>`;
}

/* 이벤트에 따라 붙는 기사.
   이벤트가 실제로 일어난 뒤에야 기사가 생기므로 글과 함께 오지 않는다.
   주중에 갱신되는 별도 파일을 받아 해당 이벤트 밑에 붙인다.
   파일이 아직 없으면(404) 조용히 넘어간다 — 발행 직후가 그 상태다. */
async function mountEventArticles(root, week) {
  if (!week) return;

  let data;
  try {
    const env = await fetchJson(`${POSTS_DIR}/${encPath(`${week}.events.enc.json`)}`);
    data = JSON.parse(await openEnvelope(state.keys, env));
  } catch {
    return;   // 아직 갱신 전이거나 붙을 기사가 없다
  }
  if (!data || !Array.isArray(data.events)) return;

  let any = false;
  for (const ev of data.events) {
    const list = (ev.articles || []);
    if (!list.length) continue;
    // idx 는 update-events.ps1 이 붙인 이벤트 순번이다. 글의 이벤트 목록과
    // 같은 함수·같은 초안에서 나오므로 순서가 일치한다.
    const li = root.querySelector(`.ev[data-idx="${Number(ev.idx)}"]`);
    if (!li) continue;

    const items = list.map((a) => `
      <li>
        <a href="${escapeHtml(a.link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(a.title)}</a>
        <span class="ev-src">${escapeHtml(a.source || '')}</span>
      </li>`).join('');
    li.insertAdjacentHTML('beforeend', `<ul class="ev-links">${items}</ul>`);
    any = true;
  }

  if (any && data.updated) {
    const sec = root.querySelector('.events');
    if (sec) sec.insertAdjacentHTML('beforeend', `<p class="ev-updated">기사 갱신: ${escapeHtml(data.updated)}</p>`);
  }
}

/* ================= 화면 ================= */

function formatDate(iso) {
  const d = new Date(`${iso}T00:00:00`);
  if (isNaN(d)) return iso;
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
}

/* 목록은 최근 5편만 먼저 보여준다.
   글이 쌓일수록 첫 화면이 스크롤만 길어지는데, 들어오는 사람 대부분은
   최근 것을 보러 온다. 한 번 펼치면 세션 동안 펼친 채로 둔다 —
   글을 읽고 뒤로 나왔을 때 다시 접혀 있으면 성가시다. */
const LIST_PAGE = 5;
let listShown = LIST_PAGE;

function renderList(startTab) {
  els.backBtn.hidden = true;
  els.view.classList.add('deck-mode');
  // 첫 화면은 PF 레이더 (매일 바뀌는 칸이 앞에 와야 다시 온다 - 2026-11-04). 레이더 자료가 없으면 채권동향.
  state.tab = startTab || (state.radar ? 'radar' : 'posts');
  document.title = (state.tab === 'posts' || state.tab === 'radar')
    ? SITE_NAME
    : `${(tabList().find((p) => p.slug === state.tab) || {}).title} · ${SITE_NAME}`;

  if (!state.index.length) {
    els.view.classList.remove('deck-mode');
    els.view.innerHTML = `
      <div class="empty">
        <p>아직 발행된 글이 없습니다.</p>
        <p>초안을 완성한 뒤 발행하세요.</p>
        <code>.\\publish.ps1 -Path drafts\\draft-....md</code>
      </div>`;
    setProgress(false);
    return;
  }

  // 표지. 화면마다 하나씩 둔다 - 옆으로 넘기면 표지째 넘어가야
  // 각 화면이 독립된 페이지로 읽힌다.
  const latest = state.index[0];
  const span = state.index.length > 1
    ? `${formatDate(state.index[state.index.length - 1].date)} ~ ${formatDate(latest.date)}`
    : formatDate(latest.date);

  const hero = `
    <header class="hero">
      <div class="hero-body">
        <p class="hero-kicker">WEEKLY BOND MARKET REVIEW</p>
        <h1 class="hero-title">주간 채권시장 동향<span class="hero-badge">WEEKLY</span></h1>
        <div class="hero-author">
          <span class="hero-avatar" aria-hidden="true">${escapeHtml(AUTHOR.name[0])}</span>
          <span class="hero-who">
            <b>${escapeHtml(AUTHOR.name)} ${escapeHtml(AUTHOR.title)}</b>
            <span>${escapeHtml(AUTHOR.org)} ${escapeHtml(AUTHOR.team)}</span>
            ${AUTHOR.email ? `<a class="hero-mail" href="mailto:${escapeHtml(AUTHOR.email)}">${escapeHtml(AUTHOR.email)}</a>` : ''}
            <a class="hero-tel" href="tel:${escapeHtml(AUTHOR.tel.replace(/-/g, ''))}">${escapeHtml(AUTHOR.tel)}</a>
          </span>
          <span class="hero-cert">${escapeHtml(AUTHOR.cert)}</span>
        </div>
        <div class="hero-stats">
          <span><b>${state.index.length}</b>편</span>
          <span class="hero-sep">·</span>
          <span>${escapeHtml(span)}</span>
        </div>
      </div>
    </header>`;

  // 상시 페이지의 표지. 제목만 다르고 틀은 채권동향과 똑같이 간다.
  // 작성자 줄도 그대로 둔다 - 어느 화면에 있든 누가 만든 자료인지 보여야 한다.
  const author = `
    <div class="hero-author">
      <span class="hero-avatar" aria-hidden="true">${escapeHtml(AUTHOR.name[0] || '')}</span>
      <span class="hero-who">
        <b>${escapeHtml(AUTHOR.name)} ${escapeHtml(AUTHOR.title)}</b>
        <span>${escapeHtml(AUTHOR.org)} ${escapeHtml(AUTHOR.team)}</span>
        ${AUTHOR.email ? `<a class="hero-mail" href="mailto:${escapeHtml(AUTHOR.email)}">${escapeHtml(AUTHOR.email)}</a>` : ''}
        <a class="hero-tel" href="tel:${escapeHtml((AUTHOR.tel || '').replace(/-/g, ''))}">${escapeHtml(AUTHOR.tel)}</a>
      </span>
      <span class="hero-cert">${escapeHtml(AUTHOR.cert)}</span>
    </div>`;

  const pageHero = (p) => `
    <header class="hero">
      <div class="hero-body">
        <p class="hero-kicker">${escapeHtml(p.kicker || 'REFERENCE')}</p>
        <h1 class="hero-title">${escapeHtml(p.title)}${p.badge ? `<span class="hero-badge">${escapeHtml(p.badge)}</span>` : ''}</h1>
        ${author}
        ${p.sub ? `<div class="hero-stats"><span>${escapeHtml(p.sub)}</span></div>` : ''}
      </div>
    </header>`;

  const total = state.index.length;
  const shown = Math.min(listShown, total);
  const rest = total - shown;

  const cards = state.index.slice(0, shown).map((p, i) => `
    <a class="card" href="#/p/${encodeURIComponent(p.slug)}">
      <div class="card-meta">
        <span class="chip">${escapeHtml(p.week || '')}</span>
        <span>${formatDate(p.date)}</span>
        ${i === 0 && isFresh(p.date) ? '<span class="new-badge">NEW</span>' : ''}
      </div>
      <h3 class="card-title">${escapeHtml(p.title)}</h3>
      ${p.summary ? `<p class="card-summary">${escapeHtml(p.summary)}</p>` : ''}
    </a>`).join('');

  const more = rest > 0
    ? `<button class="more" id="more-btn" type="button">이전 글 ${rest}편 더 보기</button>`
    : '';

  // 세 화면을 한꺼번에 그려 가로로 늘어놓는다. 넘길 때마다 다시 그리면
  // 스크롤 위치가 튀고, 넘기는 도중에 옆 화면이 비어 보인다.
  //
  // 표지와 배너를 화면마다 넣는다. 위에 고정해 두면 아래쪽만 미끄러져
  // '페이지가 넘어간다'는 느낌이 안 난다. 한 번에 한 화면만 보이므로
  // 배너가 세 번 있어도 겹쳐 보이지 않는다.
  const banner = renderBanner();

  const postsSlide = `
    <section class="slide" data-slug="posts">
      ${hero}
      ${banner}
      <div class="list-head">
        <h2>발행글</h2>
        <span class="list-count">${shown} / ${total}편</span>
      </div>
      ${cards}
      ${more}
    </section>`;

  // 제도는 전용 서식으로 그린다. 마크다운을 거치지 않는다.
  const policySlide = state.policy.length ? `
    <section class="slide" data-slug="policy">
      ${pageHero({
        kicker: 'POLICY & REGULATION',
        title: '부동산 제도 규제',
        sub: '정부가 발표한 부동산·가계대출 제도를 정리해놨습니다. 항목을 누르면 세부 내용이 열립니다',
      })}
      ${banner}
      <div class="page-body">${renderPolicySlide()}</div>
    </section>` : '';

  // PF 레이더도 전용 서식. full 비밀번호에만 데이터가 온다.
  const radarSlide = state.radar ? `
    <section class="slide" data-slug="radar">
      ${pageHero({
        kicker: 'PF RADAR',
        title: 'PF 레이더',
        badge: 'DAILY',
        sub: '신평사 평가의견서·금융투자협회 발행·DART 공시·청약홈을 SPC 기준으로 매일 업데이트합니다.',
      })}
      ${banner}
      <div class="page-body">${renderRadarSlide(state.radar)}</div>
    </section>` : '';

  const pageSlides = state.pages.map((p) => `
    <section class="slide" data-slug="${escapeHtml(p.slug)}">
      ${pageHero(p)}
      ${banner}
      <div class="page-body"><div class="prose">${renderMarkdown(p.body)}</div></div>
    </section>`).join('');

  els.view.innerHTML = `
    ${renderTabs()}
    <div class="deck">${radarSlide}${postsSlide}${policySlide}${pageSlides}</div>
    ${renderNext()}`;

  mountDeck();
  mountRadar(els.view);
  mountUnsold(els.view);
  mountGeo(els.view);
  mountPfMarket(els.view);
  els.view.querySelectorAll('.slide .page-body').forEach(groupIntoCards);
  mountMotion(els.view, calmNext);
  calmNext = false;

  const btn = document.getElementById('more-btn');
  if (btn) {
    btn.addEventListener('click', () => {
      listShown = total;
      // 같은 화면을 다시 그리는 것이라 표지·카드 등장 움직임을 또 보여주지 않는다
      calmNext = true;
      renderList();
      // 펼친 자리에서 이어 보도록 방금 드러난 첫 글로 옮긴다.
      const first = els.view.querySelectorAll('.card')[shown];
      if (first) first.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  }

  setProgress(false);
}

/* ================= 상시 배너 ================= */

/* 매일 보는 지표 셋만 띄운다. 열 개를 늘어놓으면 아무것도 눈에 안 들어온다.
 * COFIX 는 월 1회 공시라 '몇 월분'인지 같이 적는다 - 안 적으면 오늘
 * 숫자로 오해한다. */
function sparkPath(vals, w, h) {
  if (!vals || vals.length < 2) return '';
  const min = Math.min(...vals), max = Math.max(...vals);
  const span = max - min || 1;
  const step = w / (vals.length - 1);
  return vals.map((v, i) =>
    `${i ? 'L' : 'M'}${(i * step).toFixed(1)},${(h - ((v - min) / span) * h).toFixed(1)}`).join(' ');
}

function renderBanner() {
  const items = state.banner;
  if (!items || !items.length) return '';

  const cells = items.map((b) => {
    const d = b.delta;
    const cls = d > 0 ? 'up' : d < 0 ? 'down' : '';
    const sign = d > 0 ? '+' : '';
    // 금리는 %p 라 소수 두 자리가 맞지만 스프레드는 bp 라 '+2.00bp' 가 어색하다.
    // 항목이 자리수와 단위를 들고 오면 그대로 쓰고, 없으면 예전 그대로 둔다.
    const dg = (b.deltaDigits === undefined || b.deltaDigits === null) ? 2 : Number(b.deltaDigits);
    const du = b.deltaUnit ? escapeHtml(b.deltaUnit) : '';
    const delta = (d === null || d === undefined)
      ? ''
      : `<span class="bn-delta ${cls}">${sign}${d.toFixed(dg)}${du}<i>${escapeHtml(b.deltaNote || '')}</i></span>`;
    const path = sparkPath(b.spark, 64, 20);
    // 선(.ln) + 아래 옅은 면(.ar) + 마지막 값 자리의 점(.bn-dot).
    // 화면에 들어오면 선이 그려지고 면·점이 뒤따른다 (styles.css 2026-10 개편).
    // 점은 SVG 안에 두면 preserveAspectRatio="none" 에 눌려 타원이 되므로 밖에 띄운다.
    // 선은 위아래 여백(5px/3px) 안에 그려지므로 점의 세로 자리도 그만큼 맞춘다.
    let spark = '';
    if (path) {
      const pts = path.match(/[\d.]+,[\d.]+/g);
      const [lx, ly] = pts[pts.length - 1].split(',').map(Number);
      const x0 = path.match(/^M([\d.]+)/)[1];
      spark = `
        <span class="bn-sparkwrap">
          <svg class="bn-spark" viewBox="0 0 64 20" preserveAspectRatio="none" aria-hidden="true">
            <path class="ar" d="${path} L64,20 L${x0},20 Z" fill="currentColor" fill-opacity=".12"/>
            <path class="ln" pathLength="1" d="${path}" fill="none" stroke="currentColor" stroke-width="1.6"
                  stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <i class="bn-dot" aria-hidden="true"
             style="left:${((lx / 64) * 100).toFixed(2)}%;top:calc(5px + ${(ly / 20).toFixed(3)} * (100% - 8px))"></i>
        </span>`;
    }
    return `
      <div class="bn-item ${cls}">
        <span class="bn-label">${escapeHtml(b.label)}</span>
        <span class="bn-value">${escapeHtml(b.value)}<em>${escapeHtml(b.unit || '')}</em></span>
        ${delta}
        ${spark}
        <span class="bn-note">${escapeHtml(b.note || '')}</span>
      </div>`;
  }).join('');

  // 칸 수를 알려 준다. 3열 고정이라 네 개가 되면 아랫줄에 하나만 떨어진다.
  return `<section class="banner" data-n="${items.length}" aria-label="주요 지표">${cells}${renderFreshness()}</section>`;
}

/* 마지막으로 수집이 돈 시각.
 *
 * 수집이 멈춰도 아무 소리가 안 난다. Actions 의 실패 알림은 if: failure()
 * 라서 '실행이 아예 안 되는' 경우를 못 잡고, 저장소는 커밋이 끊길 뿐이고,
 * 사이트는 옛 화면을 그대로 보여준다. 8/26 밤에 예약 실행이 조용히 멈췄을
 * 때 Actions 탭은 101건 전부 초록색이었고, 그래서 8/27 금통위 기사를
 * 하루 통째로 놓쳤다.
 *
 * 그래서 Actions 밖에 신호를 하나 둔다. 사이트를 열 때마다 보이므로
 * 예약 실행이 멈춰도 작동한다 - 오히려 멈춰야 눈에 띈다. */
/* 이 시각을 찍는 것은 수집이 아니라 배포다(publish-pages 의 updatedAt).
 * 수집은 예전처럼 3시간마다 돌지만, 무료 분을 아끼려고 배포를 하루 두 번
 * (한국시간 7시 37분, 19시 37분)으로 줄였다. 정상일 때 최대 간격이
 * 12시간이라 8로 두면 매일 밤 오경보가 뜬다. 한 번을 통째로 거르면
 * 24시간이 되므로 그 사이에 둔다. */
const STALE_HOURS = 14;

function renderFreshness() {
  const iso = state.updatedAt;
  const shown = state.updated;
  if (!shown) return '';

  // updatedAt 이 없는 옛 파일이면 시각만 조용히 적고 판정은 하지 않는다.
  const t = iso ? Date.parse(iso) : NaN;
  if (!isFinite(t)) {
    return `<p class="bn-fresh">마지막 갱신 ${escapeHtml(shown)}</p>`;
  }

  const hours = (Date.now() - t) / 3600000;
  // 러너 시계가 조금 앞서 있어도 '-1시간 전'이 되지 않게 바닥을 둔다.
  const age = hours < 1
    ? '방금'
    : hours < 24
      ? `${Math.floor(hours)}시간 전`
      : `${Math.floor(hours / 24)}일 전`;

  const stale = hours >= STALE_HOURS;
  const mark = stale ? '<b>갱신이 멈춰 있습니다</b> · ' : '';
  // 갱신이 멈춰 있을 때는 다음 시각을 약속하지 않는다. 멈춰 있다고 적고
  // 바로 뒤에 '다음 20:40' 을 붙이면 말이 서로 어긋난다.
  const next = stale ? '' : ` <i>· ${nextRefreshAt()}</i>`;
  return `<p class="bn-fresh${stale ? ' stale' : ''}">
            ${mark}마지막 갱신 ${escapeHtml(shown)} <i>(${age})</i>${next}
          </p>`;
}

/* 수치·표를 다시 굽는 회차는 하루 두 번이다 (collect.yml 의 무거운 회차 -
 * 외부 크론이 KST 08:37·20:37 에 깨우고 10~20분 걸린다). "마지막 갱신
 * 9시간 전" 만 보이면 멈춘 것으로 읽혀서, 다음 회차를 같이 적어 둔다.
 *
 * 읽는 기기의 표준시가 무엇이든 한국시간으로 계산한다. 해외에서 열면
 * 그 기기 시간으로 '다음 20:40' 이 떠 버리기 때문이다. */
function nextRefreshAt() {
  const kst = new Date(Date.now() + (new Date().getTimezoneOffset() + 540) * 60000);
  const now = kst.getHours() * 60 + kst.getMinutes();
  const slots = [8 * 60 + 55, 20 * 60 + 55];
  const hit = slots.find((s) => s > now);
  const at = hit === undefined ? slots[0] : hit;
  const hh = String(Math.floor(at / 60)).padStart(2, '0');
  const mm = String(at % 60).padStart(2, '0');
  // '다음 내일 08:55' 은 말이 겹친다. 오늘 안이면 '다음', 넘어가면 '내일'.
  return `${hit === undefined ? '내일' : '다음'} ${hh}:${mm} 무렵`;
}

/* ================= 탭 ================= */

/* 발행글 / 제도·규제 / 용어 노트를 옆으로 넘겨 오간다.
 * 세 화면이 같은 틀을 쓰므로 탭 줄을 각 화면이 똑같이 그린다. */
function tabList() {
  // PF 레이더가 첫 칸, 주간 채권동향이 둘째 칸 (2026-11-04).
  const list = [];
  if (state.radar) list.push({ slug: 'radar', title: 'PF 레이더', dot: radarTodayCount() > 0 });
  list.push({ slug: 'posts', title: '주간 채권동향' });
  if (state.policy.length) list.push({ slug: 'policy', title: '부동산 제도 규제' });
  return list.concat(state.pages.map((p) => ({ slug: p.slug, title: p.title })));
}

/* 맨 위 이름표. 옆에 다른 화면이 있다는 것을 글자로 알린다.
 *
 * 휴대폰에서 화살표를 화면 가운데에 두면 배너 숫자를 덮고, 아래 모서리로
 * 내리면 눈에 안 띈다. 이름이 적혀 있으면 무엇이 더 있는지까지 보이고
 * 누르면 바로 간다. 손가락으로 넘기면 이름표가 따라 바뀐다 (mountDeck). */
function renderTabs() {
  const tabs = tabList();
  if (tabs.length < 2) return '';
  const cur = tabs.some((t) => t.slug === state.tab) ? state.tab : 'posts';
  return `<nav class="dtabs" aria-label="화면 이동">${tabs.map((t) => `
    <button type="button" class="dtab${t.slug === cur ? ' on' : ''}" data-slug="${escapeHtml(t.slug)}"
            ${t.slug === cur ? 'aria-current="page"' : ''}>${escapeHtml(t.title)}${t.dot ? '<i class="dtab-dot" aria-label="오늘 새 소식"></i>' : ''}</button>`).join('')}
  </nav>`;
}

/* 옆으로 더 있다는 것을 알리는 화살표 하나.
 *
 * 점을 여러 개 늘어놓으면 '표시'로만 읽히고 눌러볼 생각을 안 한다.
 * 화살표 하나가 가장자리에 떠 있으면 "뭐가 더 있나" 하고 눌러보게 된다.
 * 마지막 칸에서는 방향을 뒤집어 처음으로 돌아간다. */
function renderNext() {
  if (tabList().length < 2) return '';
  const arrow = (dir) => `
    <button class="navbtn ${dir}" type="button" data-dir="${dir}"
            aria-label="${dir === 'next' ? '다음' : '이전'} 화면">
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
        <path d="M9 5l7 7-7 7" fill="none" stroke="currentColor"
              stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    </button>`;
  // 화면 가장자리가 아니라 본문 상자 옆에 붙인다. 끝으로 밀어두면
  // 넓은 화면에서 본문과 멀어져 눈에 안 들어온다.
  return `<div class="navwrap">${arrow('prev')}${arrow('next')}</div>`;
}

/* ================= 부동산 제도 ================= */

/* 제도 하나가 카드 하나다.
 *
 * 마크다운에 규칙을 얹어 그리던 것을 전용 서식으로 바꿨다. 손으로 쓴 글과
 * 자동으로 붙는 기사가 따로 놀아 난잡했고, 기사가 제도가 아니라 날짜 밑에
 * 붙어 무엇에 대한 기사인지 알 수 없었다. 이제 기사는 그 제도 안에 있다.
 *
 * 바뀌는 값은 표로 그리지 않는다. 좁은 화면에서 표는 가로로 넘쳐
 * 읽으려면 옆으로 밀어야 한다. 한 줄에 '항목 / 이전 → 이후' 로 세운다. */
function renderPolicyCard(p) {
  // 새로 생기는 제도는 '전' 이 없다. 그때 '— → 30% 이상' 으로 그리면
  // 취소선 그은 줄표가 먼저 눈에 걸리고 줄만 길어진다. 값만 보여준다.
  const changes = (p.changes || []).map((c) => {
    const had = c.from && c.from !== '—' && c.from !== '-';
    const move = had
      ? `<span class="pc-from">${escapeHtml(c.from)}</span>
         <span class="pc-arrow" aria-hidden="true">→</span>
         <b class="pc-to">${escapeHtml(c.to)}</b>`
      : `<b class="pc-to">${escapeHtml(c.to)}</b>`;
    return `
    <li class="pc-row">
      <span class="pc-label">${escapeHtml(c.label)}</span>
      <span class="pc-move">${move}</span>
      ${c.when ? `<span class="pc-when">${escapeHtml(c.when)}</span>` : ''}
    </li>`;
  }).join('');

  const details = (p.details || []).map((d) => `
    <details class="pfold">
      <summary>${escapeHtml(d.title)}</summary>
      ${(d.body || []).map((t) => `<p>${escapeHtml(t)}</p>`).join('')}
    </details>`).join('');

  const arts = (p.articles || []);
  const articles = arts.length ? `
    <details class="pfold pc-arts">
      <summary>관련 기사 ${arts.length}건</summary>
      <ul class="pc-links">
        ${arts.map((a) => `
          <li>
            <a href="${escapeHtml(a.link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(a.title)}</a>
            <span>${escapeHtml(a.date)}</span>
          </li>`).join('')}
      </ul>
    </details>` : '';

  // 바뀌는 값은 채권동향의 서두 요약과 같은 하늘색 상자에 담는다.
  // 카드 안이 온통 하얀색이면 무엇이 요점인지 눈이 잡지 못한다.
  const digest = (p.lead || changes) ? `
    <aside class="digest pc-digest">
      <div class="digest-label">요약</div>
      ${p.lead ? `<p class="digest-lead">${escapeHtml(p.lead)}</p>` : ''}
      ${changes ? `<ul class="pc-changes">${changes}</ul>` : ''}
    </aside>` : '';

  // 제목 옆 꼬리표는 이 세 가지만 받는다. 다른 말이 오면 안 그린다 -
  // 색이 정해지지 않은 꼬리표가 섞이면 무엇이 무엇인지 헷갈린다.
  const ST = { '확정': 'fix', '예정': 'plan', '검토': 'review' };
  const status = ST[p.status]
    ? ` <span class="pc-status st-${ST[p.status]}">${escapeHtml(p.status)}</span>` : '';

  return `
    <article class="pcard${p.important ? ' is-imp' : ''}">
      <header class="pc-head">
        ${p.important ? '<span class="pc-imp">중요</span>' : ''}
        <h2>${escapeHtml(p.title)}${status}</h2>
        <div class="pc-meta">
          ${p.announced ? `<span class="chip">${escapeHtml(p.announced)}</span>` : ''}
          ${p.effect ? `<span class="pc-effect">${escapeHtml(p.effect)}</span>` : ''}
        </div>
      </header>
      ${digest}
      ${details}
      ${articles}
    </article>`;
}

/* 안내 문구는 표지의 부제로 올린다. 배너 바로 밑에 또 글을 두면
 * 표지·배너·안내가 세 겹으로 쌓여 정작 내용이 한참 아래로 밀린다. */
function renderPolicySlide() {
  return `
    ${state.policy.map(renderPolicyCard).join('')}
    <p class="pc-foot">
      <span class="pc-leg"><span class="pc-status st-fix">확정</span> 내용과 시행 시점이 정해진 것</span>
      <span class="pc-leg"><span class="pc-status st-plan">예정</span> 발표됐지만 의결·조례 등 절차가 남은 것</span>
      <span class="pc-leg"><span class="pc-status st-review">검토</span> 검토 중이거나 보도 단계</span>
      <span class="pc-leg">정확한 내용은 각 부처 발표 자료를 확인하세요.</span>
    </p>`;
}

/* ================= 미분양 지도 (트리맵) =================
 * 주식 마켓맵처럼: 상자 크기 = 미분양 세대, 색 = 전월 대비 증감(늘면 빨강, 줄면 파랑 - 사이트 금리 색과 같다).
 * 시도 안에 시군구 상자를 넣는다. 위 단추로 전체 / 준공 후 / 최근 청약 미달을 바꾼다.
 * 상자를 누르면 아래에 그 지역 추이와 우리 레이더의 PF 사업장·청약 미달 단지가 나온다.
 * 좌표는 % 로 계산해 화면 폭이 바뀌어도 다시 계산하지 않는다(상자 비율은 고정 aspect). */
const UM_MODES = {
  all:  { label: '전체 미분양', val: (r) => r.v, prev: (r) => r.p },
  done: { label: '준공 후 미분양', val: (r) => r.d, prev: (r) => r.dp },
  ps:   { label: '청약 미달 (60일)', val: (r) => r.ps, prev: () => null },
};
const UM_W = 100, UM_H = 112;   // 상자 비율 - styles.css 의 aspect-ratio 와 같아야 한다

function umSquarify(items, x, y, w, h) {
  const total = items.reduce((a, b) => a + b.val, 0);
  if (!total || w <= 0 || h <= 0) return [];
  const scale = (w * h) / total;
  const nodes = items.map((it) => ({ it, a: it.val * scale }));
  const out = [];
  let rect = { x, y, w, h };
  let row = [];
  const worst = (rw, len) => {
    const s = rw.reduce((a, b) => a + b.a, 0);
    let mx = -Infinity, mn = Infinity;
    rw.forEach((r) => { mx = Math.max(mx, r.a); mn = Math.min(mn, r.a); });
    return Math.max((len * len * mx) / (s * s), (s * s) / (len * len * mn));
  };
  const place = (rw) => {
    const s = rw.reduce((a, b) => a + b.a, 0);
    if (rect.w >= rect.h) {
      const cw = s / rect.h; let cy = rect.y;
      rw.forEach((r) => { const ch = r.a / cw; out.push({ it: r.it, x: rect.x, y: cy, w: cw, h: ch }); cy += ch; });
      rect = { x: rect.x + cw, y: rect.y, w: rect.w - cw, h: rect.h };
    } else {
      const ch = s / rect.w; let cx = rect.x;
      rw.forEach((r) => { const cw = r.a / ch; out.push({ it: r.it, x: cx, y: rect.y, w: cw, h: ch }); cx += cw; });
      rect = { x: rect.x, y: rect.y + ch, w: rect.w, h: rect.h - ch };
    }
  };
  for (const n of nodes) {
    const len = Math.min(rect.w, rect.h);
    if (!row.length || worst([...row, n], len) <= worst(row, len)) row.push(n);
    else { place(row); row = [n]; }
  }
  if (row.length) place(row);
  return out;
}

function umColor(mode, r) {
  const m = UM_MODES[mode];
  if (mode === 'ps') {
    const a = Math.min(1, 0.35 + Math.sqrt(r.ps || 0) / 40);
    return `rgba(180,131,42,${a.toFixed(2)})`;
  }
  const v = m.val(r), p = m.prev(r);
  if (!p) return v ? 'rgba(192,43,58,.85)' : '#8e8e93';
  const pct = (v - p) / p;
  if (Math.abs(pct) < 0.005) return '#7c7c82';
  const a = Math.min(1, 0.38 + Math.abs(pct) / 0.25 * 0.62);
  return pct > 0 ? `rgba(206,44,58,${a.toFixed(2)})` : `rgba(28,96,190,${a.toFixed(2)})`;
}

function umPct(v, p) {
  if (!p) return '';
  const x = (v - p) / p * 100;
  return `${x > 0 ? '+' : ''}${x.toFixed(1)}%`;
}

function renderUnsoldBoxes(u, mode) {
  const m = UM_MODES[mode];
  const regs = (Array.isArray(u.regions) ? u.regions : []).filter((r) => (m.val(r) || 0) > 0);
  const bySido = new Map();
  regs.forEach((r) => { if (!bySido.has(r.s)) bySido.set(r.s, []); bySido.get(r.s).push(r); });
  // 휴대폰에서 이름표를 못 다는 작은 상자가 너무 많다. 전국 합계의 0.65% 안 되는 지역은 시도별로 '그 외 N곳' 하나로 묶는다.
  const allTot = regs.reduce((a, r) => a + m.val(r), 0);
  const cut = allTot * 0.0065;
  const groups = [...bySido.entries()].map(([s, rs0]) => {
    const sorted = rs0.sort((a, b) => m.val(b) - m.val(a));
    const big = sorted.filter((r) => m.val(r) >= cut), small = sorted.filter((r) => m.val(r) < cut);
    let rs = big;
    if (small.length === 1) rs = sorted;
    else if (small.length > 1) {
      const sv = small.reduce((a, r) => a + m.val(r), 0), sp = small.reduce((a, r) => a + (m.prev(r) || 0), 0);
      const o = { s, n: `그 외 ${small.length}곳`, rest: small, v: 0, p: 0, d: 0, dp: 0, ps: 0 };
      if (mode === 'all') { o.v = sv; o.p = sp; } else if (mode === 'done') { o.d = sv; o.dp = sp; } else { o.ps = sv; }
      rs = [...big, o];
    }
    return { s, rs, val: sorted.reduce((a, r) => a + m.val(r), 0) };
  })
    .sort((a, b) => b.val - a.val);
  const total = groups.reduce((a, g) => a + g.val, 0);
  const gl = umSquarify(groups.map((g) => ({ ...g })), 0, 0, UM_W, UM_H);
  let html = '';
  gl.forEach((g) => {
    const inner = umSquarify(g.it.rs.map((r) => ({ r, val: m.val(r) })), g.x, g.y, g.w, g.h);
    inner.forEach((b) => {
      const r = b.it.r;
      // 휴대폰 폭(약 315px)에서 1% 는 3px 남짓. 글자가 상자를 넘지 않을 때만 이름표를 단다.
      const fs = Math.max(8.5, Math.min(16, Math.min(b.w * 0.75, b.h * 1.5)));
      const v = m.val(r), p = m.prev(r);
      let label = '';
      if (b.w >= 17 && b.h >= 10) label = `<b style="font-size:${fs.toFixed(1)}px">${escapeHtml(r.n)}</b><span>${Number(v).toLocaleString('ko-KR')}${mode === 'ps' ? '세대' : '호'}${p ? ` · ${umPct(v, p)}` : ''}</span>`;
      else if (b.w >= 8 && b.h >= 4.5) label = `<b style="font-size:${fs.toFixed(1)}px">${escapeHtml(r.n)}</b>`;
      html += `<button type="button" class="um-box" data-k="${escapeHtml(r.s + '|' + r.n)}"
        style="left:${(b.x / UM_W * 100).toFixed(3)}%;top:${(b.y / UM_H * 100).toFixed(3)}%;width:${(b.w / UM_W * 100).toFixed(3)}%;height:${(b.h / UM_H * 100).toFixed(3)}%;background:${umColor(mode, r)}"
        aria-label="${escapeHtml(`${r.s} ${r.n} ${v}`)}">${label}</button>`;
    });
    // 시도 테두리와 이름표
    const gBig = g.w >= 22 && g.h >= 16;
    html += `<div class="um-grp" style="left:${(g.x / UM_W * 100).toFixed(3)}%;top:${(g.y / UM_H * 100).toFixed(3)}%;width:${(g.w / UM_W * 100).toFixed(3)}%;height:${(g.h / UM_H * 100).toFixed(3)}%">${gBig ? `<span>${escapeHtml(g.it.s)} ${Math.round(g.it.val / total * 100)}%</span>` : ''}</div>`;
  });
  return { html, total };
}

function renderUnsoldDetail(u, key, mode) {
  if (key.includes('|그 외 ')) {
    const sido = key.split('|')[0];
    const m = UM_MODES[mode || 'all'];
    const all = (u.regions || []).filter((x) => x.s === sido && (m.val(x) || 0) > 0);
    const tot = all.reduce((a, r) => a + m.val(r), 0);
    const cut = (u.regions || []).reduce((a, r) => a + (m.val(r) || 0), 0) * 0.0065;
    const rest = all.filter((r) => m.val(r) < cut).sort((a, b) => m.val(b) - m.val(a));
    return `<div class="um-det"><div class="um-det-h"><b>${escapeHtml(sido)} 그 외 ${rest.length}곳</b><span>${escapeHtml(m.label)}</span></div>
      <ul class="um-list">${rest.map((r) => `<li><b>${escapeHtml(r.n)}</b><span>${Number(m.val(r)).toLocaleString('ko-KR')}${mode === 'ps' ? '세대' : '호'}${m.prev(r) ? ` · ${umPct(m.val(r), m.prev(r))}` : ''}</span></li>`).join('')}</ul></div>`;
  }
  const r = (u.regions || []).find((x) => `${x.s}|${x.n}` === key);
  if (!r) return '';
  const n = (v) => Number(v || 0).toLocaleString('ko-KR');
  const t = Array.isArray(r.t) ? r.t : [];
  const mx = Math.max(1, ...t), mn = Math.min(...t);
  const pts = t.map((v, i) => `${(i / Math.max(1, t.length - 1) * 100).toFixed(1)},${(28 - (v - mn) / Math.max(1, mx - mn) * 24).toFixed(1)}`).join(' ');
  const months = Array.isArray(u.months) ? u.months : [];
  const pf = (r.pfl || []).map((x) => `<li><b>${escapeHtml(x.p || '')}</b><span>${escapeHtml(x.b || '')}${x.o ? ` · ${n(x.o)}억원` : ''}</span></li>`).join('');
  const ps = (r.psl || []).map((x) => `<li><b>${escapeHtml(x.n)}</b><span>공급 ${n(x.su)} · 미달 ${n(x.sh)}세대</span></li>`).join('');
  return `
    <div class="um-det">
      <div class="um-det-h"><b>${escapeHtml(r.s)} ${escapeHtml(r.n)}</b><span>${escapeHtml(u.asOf || '')} 기준</span></div>
      <div class="um-det-nums">
        <div><span>미분양</span><b>${n(r.v)}호</b><em class="${r.v > r.p ? 'up' : r.v < r.p ? 'down' : ''}">${umPct(r.v, r.p) || '-'}</em></div>
        <div><span>준공 후</span><b>${n(r.d)}호</b><em class="${r.d > r.dp ? 'up' : r.d < r.dp ? 'down' : ''}">${umPct(r.d, r.dp) || '-'}</em></div>
        <div><span>청약 미달 60일</span><b>${n(r.ps)}세대</b><em></em></div>
      </div>
      ${t.length > 1 ? `<div class="um-spark"><svg viewBox="0 0 100 30" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>
        <div class="um-spark-x"><span>${escapeHtml(months[0] || '')}</span><span>${escapeHtml(months[months.length - 1] || '')}</span></div></div>` : ''}
      ${r.pf ? `<div class="um-det-sub">이 지역 PF 유동화 SPC ${r.pf}곳 · 잔액 ${n(r.pfo)}억원</div><ul class="um-list">${pf}</ul>` : '<div class="um-det-sub">이 지역에 잔액이 있는 PF 유동화 SPC는 없습니다.</div>'}
      ${ps ? `<div class="um-det-sub">최근 60일 청약 미달 단지</div><ul class="um-list">${ps}</ul>` : ''}
    </div>`;
}

function renderUnsoldSection(u) {
  if (!u || !Array.isArray(u.regions) || !u.regions.length) return '';
  const tot = u.regions.reduce((a, r) => a + (r.v || 0), 0);
  const prv = u.regions.reduce((a, r) => a + (r.p || 0), 0);
  const dn = u.regions.reduce((a, r) => a + (r.d || 0), 0);
  const { html } = renderUnsoldBoxes(u, 'all');
  const ym = (s) => (s ? `${s.slice(0, 4)}년 ${Number(s.slice(5, 7))}월` : '');
  return `
    <section class="rd-sec um-sec">
      <h2>미분양 지도</h2>
      <p class="rd-lead">${ym(u.asOf)} 전국 미분양 ${tot.toLocaleString('ko-KR')}호(전월 대비 ${umPct(tot, prv)}), 이 가운데 준공 후 미분양 ${dn.toLocaleString('ko-KR')}호.
        상자 크기는 세대 수, 색은 전월 대비 증감입니다. 상자를 누르면 그 지역 추이와 PF 사업장·청약 미달 단지가 열립니다.</p>
      <div class="um-modes">${Object.entries(UM_MODES).map(([k, m]) => `<button type="button" class="um-mode${k === 'all' ? ' on' : ''}" data-mode="${k}">${m.label}</button>`).join('')}</div>
      <div class="um-map">${html}</div>
      <div class="um-legend"><span class="dn">감소</span><i></i><span class="up">증가</span><em>자료: 국토교통부 미분양주택현황보고 · 매월 말 갱신</em></div>
      <div class="um-detail" hidden></div>
    </section>`;
}

function mountUnsold(root) {
  const sec = root.querySelector('.um-sec');
  const u = state.radar && state.radar.unsold;
  if (!sec || !u) return;
  let mode = 'all';
  sec.addEventListener('click', (e) => {
    const mb = e.target.closest('.um-mode');
    if (mb) {
      mode = mb.dataset.mode;
      sec.querySelectorAll('.um-mode').forEach((x) => x.classList.toggle('on', x === mb));
      sec.querySelector('.um-map').innerHTML = renderUnsoldBoxes(u, mode).html;
      sec.querySelector('.um-legend').classList.toggle('ps', mode === 'ps');
      return;
    }
    const bx = e.target.closest('.um-box');
    if (bx) {
      sec.querySelectorAll('.um-box.on').forEach((x) => x.classList.remove('on'));
      bx.classList.add('on');
      const det = sec.querySelector('.um-detail');
      det.innerHTML = renderUnsoldDetail(u, bx.dataset.k, mode);
      det.hidden = false;
      det.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  });
}

/* ================= PF·분양 지도 (카카오 지도) =================
 * 잔액이 있는 PF 유동화 사업장(신평사 의견서)과 최근 60일 청약 결과(청약홈)를 한 지도에 올린다.
 * 분양이 잘 되는지(청약)와 그 사업장 PF 가 누구 확약으로 얼마에 굴러가는지(유동화)를 한 화면에서
 * 보게 하려는 것이다 - 분양 지도만 있는 곳(부동산빌리지 등)과 다른 점이 이 겹침이다.
 * 좌표는 geocode.ps1 이 카카오 주소 검색으로 미리 받아 둔다. 지번을 못 맞춘 곳은 동·시군구
 * 중심에 '대략 위치'(속이 빈 원)로 찍는다. 같은 자리의 SPC 는 한 점으로 묶는다.
 * 키(state.mapKey)는 암호화된 묶음 안에만 있고, 이 구역이 화면에 들어올 때 SDK 를 받는다. */
let kakaoLoading = null;
function loadKakaoMaps(key) {
  if (window.kakao && window.kakao.maps && window.kakao.maps.LatLng) return Promise.resolve();
  if (kakaoLoading) return kakaoLoading;
  kakaoLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(key)}&autoload=false`;
    s.onload = () => { try { window.kakao.maps.load(resolve); } catch (e) { reject(e); } };
    s.onerror = () => { kakaoLoading = null; reject(new Error('kakao sdk')); };
    document.head.appendChild(s);
  });
  return kakaoLoading;
}

const gmArr = (x) => (Array.isArray(x) ? x : []);
const gmN = (v, d = 0) => (v == null || v === '' ? '-' : Number(v).toLocaleString('ko-KR', { maximumFractionDigits: d }));
const gmMd = (s) => (s ? String(s).slice(5).replace('-', '/') : '');

function renderGeoSection(g) {
  if (!g || !state.mapKey) return '';
  const pf = gmArr(g.pf), ps = gmArr(g.ps), us = gmArr(g.us), gu = gmArr(g.gu);
  if (!pf.length && !ps.length) return '';
  const gm = g.guMeta;
  const guSrc = gu.length && gm ? ` · 경기도(단지별 미분양, ${gmYm(gm.asOf)}월 말${gm.est ? ' 추정' : ''})` : '';
  const chip = (k, label, on) => `<button type="button" class="gm-chip gm-c-${k}${on ? ' on' : ''}" data-k="${k}" aria-pressed="${on}"><i></i>${label}</button>`;
  const miss = (g.pfMiss || 0) + (g.psMiss || 0);
  return `
    <section class="rd-sec gm-sec">
      <h2>PF·분양 지도</h2>
      <p class="rd-lead">잔액이 있는 PF 유동화 사업장과 최근 60일 청약 결과를 한 지도에 올렸습니다.
        점을 누르면 시공사·확약기관·잔액이나 청약 결과가 열립니다. 속이 빈 점은 지번을 못 맞춰 동·지구 중심에 찍은 대략 위치입니다.${gu.length ? `
        네모는 경기도에서 미분양이 남은 단지입니다. 누르면 분양률·주택형별 잔여와 같은 자리의 PF 유동화가 함께 열립니다.` : ''}</p>
      <div class="gm-chips">
        ${chip('pf', `PF 사업장 ${gmN(pf.length)}`, true)}${chip('ps', `${gu.length ? '청약' : '청약 결과'} ${gmN(ps.length)}`, true)}${gu.length ? chip('gu', `경기 미분양 ${gmN(gu.length)}`, true) : ''}${us.length ? chip('us', `시군구 ${gmN(us.length)}`, false) : ''}
      </div>
      <div class="gm-map" aria-label="PF·분양 지도"><div class="gm-ph">지도를 불러오는 중…</div></div>
      <div class="gm-legend"><span><i class="gm-pf"></i>PF 사업장(크기 = 잔액)</span><span><i class="gm-ps sh"></i>청약 미달</span><span><i class="gm-ps ok"></i>청약 마감</span>${gu.length ? '<span><i class="gm-gu"></i>경기 미분양 단지(진할수록 분양률 낮음)</span>' : ''}</div>
      <div class="gm-detail" hidden></div>
      <p class="gm-foot">자료: 신평사 평가의견서·금융투자협회(PF) · 청약홈(청약) · 국토교통부(미분양)${guSrc} · 지도 카카오${miss ? ` · 위치를 못 찾아 뺀 곳 ${gmN(miss)}` : ''}</p>
    </section>`;
}

function renderGeoPf(list) {
  const tot = list.reduce((a, p) => a + (Number(p.o) || 0), 0);
  const head = list[0];
  const rows = [...list].sort((a, b) => (b.o || 0) - (a.o || 0)).slice(0, 8).map((p) => {
    const bits = [p.b && `시공 ${p.b}`, p.l && `확약 ${p.l}`, `잔액 ${gmN(p.o)}억원`, p.rt ? `연 ${Number(p.rt).toFixed(2)}%` : '', p.g].filter(Boolean);
    return `<li><b>${escapeHtml(p.n)}</b><span>${escapeHtml(bits.join(' · '))}</span></li>`;
  }).join('');
  return `<div class="um-det">
      <div class="um-det-h"><b>${escapeHtml(head.r0 || '')} PF 유동화 ${list.length}건</b><span>잔액 ${gmN(tot)}억원${head.a ? ' · 대략 위치' : ''}</span></div>
      <ul class="um-list">${rows}</ul>
      ${list.length > 8 ? `<div class="um-det-sub">외 ${list.length - 8}건</div>` : ''}
    </div>`;
}

function renderGeoPs(p) {
  const res = p.res === '미달'
    ? `미달 ${gmN(p.sh)}세대${p.su ? ` (공급 대비 ${gmN(p.sh / p.su * 100, 1)}%)` : ''}`
    : (p.r1 ? `1순위 ${gmN(p.r1, 1)} : 1` : '마감');
  return `<div class="um-det">
      <div class="um-det-h"><b>${escapeHtml(p.n)}</b><span>청약 ${escapeHtml(gmMd(p.d))}${p.a ? ' · 대략 위치' : ''}</span></div>
      <div class="um-det-nums">
        <div><span>시공사</span><b>${escapeHtml(p.b || '-')}</b><em></em></div>
        <div><span>공급</span><b>${gmN(p.su)}세대</b><em></em></div>
        <div><span>결과</span><b class="${p.res === '미달' ? 'up' : ''}">${escapeHtml(res)}</b><em></em></div>
      </div>
    </div>`;
}

// 경기 단지별 미분양 상세 (fetch-gg-unsold.ps1). 분양률 = 1 - 잔여 / 총 분양세대 (원자료 그대로).
function gmYm(s) { return s ? String(s).replace('-', '.') : '-'; }
function gmRate(t, u) { return t > 0 ? Math.max(0, (1 - u / t) * 100) : null; }
function renderGeoGu(p) {
  const rate = gmRate(p.t, p.u);
  const d = p.up == null ? null : p.u - p.up;
  const dTxt = d == null ? '첫 집계' : d === 0 ? '변화 없음' : `${d > 0 ? '+' : ''}${gmN(d)}세대`;
  const meta = state.radar && state.radar.geo && state.radar.geo.guMeta;
  const rows = gmArr(p.tp).map(([a, t, u]) => {
    const r = gmRate(t, u);
    return `<tr><td>${gmN(a, 2)}㎡</td><td>${gmN(t)}</td><td>${gmN(u)}</td><td class="${r != null && r < 60 ? 'lo' : ''}">${r == null ? '-' : `${gmN(r, 0)}%`}</td></tr>`;
  }).join('');
  const pf = gmArr(p.pf).map((q) => {
    const bits = [q.l && `확약 ${q.l}`, q.o ? `잔액 ${gmN(q.o)}억원` : '', q.rt ? `연 ${Number(q.rt).toFixed(2)}%` : ''].filter(Boolean);
    return `<li><b>${escapeHtml(q.n)}</b><span>${escapeHtml(bits.join(' · '))}</span></li>`;
  }).join('');
  const who = [p.dv && `시행 ${p.dv}`, p.cn && p.cn !== p.dv && `시공 ${p.cn}`].filter(Boolean).join(' · ');
  return `<div class="um-det">
      <div class="um-det-h"><b>${escapeHtml(p.n)}</b><span>${escapeHtml(p.sg || '')}${p.a ? ' · 대략 위치' : ''}</span></div>
      <div class="um-det-nums">
        <div><span>분양률</span><b class="${rate != null && rate < 60 ? 'up' : ''}">${rate == null ? '-' : `${gmN(rate, 1)}%`}</b><em>잔여 ${gmN(p.u)} / ${gmN(p.t)}세대</em></div>
        <div><span>전월 대비 잔여</span><b>${escapeHtml(dTxt)}</b><em>${meta && meta.prev ? `${gmYm(meta.prev)} → ${gmYm(meta.asOf)}` : ''}</em></div>
        <div><span>청약 · 입주</span><b>${escapeHtml(gmYm(p.sub))}</b><em>입주 ${escapeHtml(gmYm(p.mv))}${p.dn ? ' (준공)' : ''}</em></div>
      </div>
      ${who ? `<div class="gm-gu-note">${escapeHtml(who)}${p.pb && p.pb !== '민간' ? ` · ${escapeHtml(p.pb)}` : ''}</div>` : ''}
      ${rows ? `<div class="um-det-sub">주택형별 잔여</div><table class="gm-gu-tbl"><thead><tr><th>전용</th><th>공급</th><th>잔여</th><th>분양률</th></tr></thead><tbody>${rows}</tbody></table>` : ''}
      ${pf ? `<div class="um-det-sub">같은 자리 PF 유동화</div><ul class="um-list">${pf}</ul>` : ''}
      ${p.url ? `<a class="gm-gu-link" href="${escapeHtml(p.url)}" target="_blank" rel="noopener">청약홈 공고 보기 ›</a>` : ''}
      ${p.nm ? '' : '<p class="gm-gu-note">원자료에 단지 이름이 없어 읍면동·시공사로 적었습니다.</p>'}
    </div>`;
}

function mountGeo(root) {
  const sec = root.querySelector('.gm-sec');
  const g = state.radar && state.radar.geo;
  if (!sec || !g || !state.mapKey) return;
  const el = sec.querySelector('.gm-map');
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    loadKakaoMaps(state.mapKey)
      .then(() => buildGeoMap(sec, el, g))
      .catch((e) => {
        console.warn('카카오 지도를 불러오지 못했습니다:', e);
        el.innerHTML = '<div class="gm-ph">지도를 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요.</div>';
      });
  };
  // 레이더 화면이 눈에 들어올 때만 SDK 를 받는다. 다른 탭만 보는 독자는 지도 값을 치르지 않는다.
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) { io.disconnect(); start(); } }, { rootMargin: '300px' });
    io.observe(el);
  } else start();
}

function buildGeoMap(sec, el, g) {
  const K = window.kakao.maps;
  el.innerHTML = '';
  const map = new K.Map(el, { center: new K.LatLng(36.25, 127.85), level: 13 });
  map.addControl(new K.ZoomControl(), K.ControlPosition.RIGHT);
  const det = sec.querySelector('.gm-detail');
  const show = (html) => { det.innerHTML = html; det.hidden = false; det.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
  const layers = { pf: [], ps: [], us: [], gu: [] };

  // 미분양: 시군구 중심에 반투명 원 (맨 아래 깔린다)
  gmArr(g.us).forEach((u) => {
    const up = u.v > u.p;
    const c = new K.Circle({
      center: new K.LatLng(u.y, u.x), radius: Math.max(1500, Math.sqrt(u.v) * 350),
      strokeWeight: 1, strokeColor: up ? '#c2410c' : '#2563eb', strokeOpacity: 0.55,
      fillColor: up ? '#f97316' : '#3b82f6', fillOpacity: 0.16,
    });
    K.event.addListener(c, 'click', () => show(renderUnsoldDetail(state.radar.unsold, `${u.s}|${u.n}`, 'all')));
    layers.us.push(c);
  });

  const dot = (lat, lng, cls, size, title, z, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `gm-dot ${cls}`;
    b.style.setProperty('--s', `${size}px`);
    b.title = title;
    b.setAttribute('aria-label', title);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      sec.querySelectorAll('.gm-dot.on').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      onClick();
    });
    return new K.CustomOverlay({ position: new K.LatLng(lat, lng), content: b, xAnchor: 0.5, yAnchor: 0.5, clickable: true, zIndex: z });
  };

  // PF: 같은 자리(한 사업장을 SPC 여럿이 나눠 맡거나, 대략 위치가 같은 동 중심에 모인 것)는 한 점으로
  const byPt = new Map();
  gmArr(g.pf).forEach((p) => { const k = `${p.y},${p.x}`; if (!byPt.has(k)) byPt.set(k, []); byPt.get(k).push(p); });
  byPt.forEach((list) => {
    const tot = list.reduce((a, p) => a + (Number(p.o) || 0), 0);
    const size = Math.round(9 + Math.min(16, Math.sqrt(tot) / 2.8));
    const p0 = list[0];
    layers.pf.push(dot(p0.y, p0.x, `gm-pf${p0.a ? ' ap' : ''}`, size, `${p0.n}${list.length > 1 ? ` 외 ${list.length - 1}건` : ''}`, 2, () => show(renderGeoPf(list))));
  });
  gmArr(g.ps).forEach((p) => {
    layers.ps.push(dot(p.y, p.x, `gm-ps ${p.res === '미달' ? 'sh' : 'ok'}${p.a ? ' ap' : ''}`, 12, p.n, 3, () => show(renderGeoPs(p))));
  });

  // 경기 단지별 미분양: 네모, 진할수록 분양률이 낮다. 크기는 잔여 세대. PF 가 붙은 단지는 남색 테두리.
  gmArr(g.gu).forEach((p) => {
    const r = gmRate(p.t, p.u);
    const cls = r == null || r >= 85 ? 'r1' : r >= 60 ? 'r2' : 'r3';
    const size = Math.round(9 + Math.min(10, Math.sqrt(p.u || 0) / 1.6));
    const title = `${p.n} · 분양률 ${r == null ? '-' : `${Math.round(r)}%`} · 잔여 ${p.u}세대`;
    layers.gu.push(dot(p.y, p.x, `gm-gu ${cls}${p.a ? ' ap' : ''}${gmArr(p.pf).length ? ' pfl' : ''}`, size, title, 1, () => show(renderGeoGu(p))));
  });

  const on = { pf: true, ps: true, us: false, gu: true };
  const apply = () => Object.keys(layers).forEach((k) => layers[k].forEach((o) => o.setMap(on[k] ? map : null)));
  apply();
  sec.querySelectorAll('.gm-chip').forEach((c) => c.addEventListener('click', () => {
    const k = c.dataset.k;
    on[k] = !on[k];
    c.classList.toggle('on', on[k]);
    c.setAttribute('aria-pressed', String(on[k]));
    apply();
  }));
}

/* ================= PF 전단채 시장 (pf-market-lib.ps1) =================
 * 매입확약 기관별 표는 만기 칸마다 최저~최고 범위라 '평균이 얼마냐, 요즘 오르냐'가 안 보였다.
 * 같은 금투협 발행내역으로 금액 가중 평균과 일별 추이를 보여준다. 기준은 매입확약 표와 같다
 * (PF 유동화 · 발행 시점 매출 · 8일 이상 · 10억 이상) - 같은 화면의 표와 숫자가 어긋나지 않게.
 * 확약기관·시공사별 줄은 full 묶음에만 들어 있다(lite 는 빈 배열로 온다). */
// 시장금리 겹치기. 기본은 CD·CP 둘 (mountPfMarket).
// 통안 91일은 PF 평균(남색)과 같은 푸른 계열이라 옅은 하늘색으로 얇게 둔다.
const PFM_LINES = [
  { k: 'cd', label: 'CD 91일', color: '#8e8e93' },
  { k: 'cp', label: 'CP 91일', color: '#b4832a' },
  { k: 'msb', label: '통안 91일', color: '#7fb3e6' },
  { k: 'ktb3', label: '국고 3년', color: '#2f9e6f' },
  { k: 'aa', label: '회사채 AA-', color: '#a855f7' },
];
function pfmEok(v) {
  const x = Math.round(Number(v) || 0);
  if (x >= 10000) { const jo = Math.floor(x / 10000), r = x % 10000; return `${jo}조${r ? ` ${r.toLocaleString('ko-KR')}억` : ''}`; }
  return `${x.toLocaleString('ko-KR')}억`;
}
const pfmPct = (v, d = 2) => (v == null ? '-' : Number(v).toFixed(d));
const pfmMd = (s) => (s ? `${Number(String(s).slice(5, 7))}/${Number(String(s).slice(8, 10))}` : '');

function renderPfMarketSection(m) {
  if (!m || !Array.isArray(m.days) || m.days.length < 5) return '';
  const last = m.last || {}, m1 = m.m1 || {};
  // CP 91일 대비는 3개월물(최근 1주)로 잰다 - 만기를 섞은 평균과 91일 CP 를 비교하면 작게 나온다.
  const bench = m.bench || {};
  const spread = bench.bp != null ? bench.bp : null;
  // 등급별 표는 화면에서 뺐다 (2026-12-08 사용자: 매입확약 기관 표가 메인이라 굳이 필요 없다).
  // 자료(m.grades)는 묶음에 남아 있어 다시 쓸 수 있다.
  const firms = Array.isArray(m.firms) ? m.firms : [];
  // 구분(단기등급)·등급(장기등급) 칸은 매입확약 기관별 표와 같게 묶음의 첫 줄에만 찍는다.
  // 장기등급이 없는 무리의 첫 줄은 '-' - 비우면 '위와 같음'으로 읽힌다 (같은 표의 규칙).
  const fRows = (rows) => {
    let pSg = null, pLg = null;
    return rows.map((f) => {
      const sgNew = f.sg !== pSg, lgNew = sgNew || f.lg !== pLg;
      const c1 = sgNew ? escapeHtml(f.sg || '') : '';
      const c2 = lgNew && f.sg !== '기타' ? escapeHtml(f.lg || '-') : '';
      pSg = f.sg; pLg = f.lg;
      const has = f.last != null && f.bp != null;
      const cls = !has ? '' : f.bp > 0 ? 'up' : f.bp < 0 ? 'down' : '';
      return `<tr${sgNew ? ' class="grp"' : ''}><td class="g1">${c1}</td><td class="g2">${c2}</td><td class="nm">${escapeHtml(f.name)}</td>
        <td class="num">${pfmPct(f.avg)}</td><td class="num">${has ? `${pfmPct(f.last)}<small>${gmN(f.rn)}건</small>` : '<span class="pfm-na">-</span>'}</td>
        <td class="num pfm-bp ${cls}">${has ? `${f.bp > 0 ? '+' : ''}${gmN(f.bp)}bp` : '-'}</td><td class="num">${pfmEok(f.eok)}</td></tr>`;
    }).join('');
  };
  // 칸 이름에 잣대(3개월물)를 바로 붙인다 - 표 아래 설명을 안 읽어도 무엇을 비교하는지 보이게.
  const fHead = (lab) => `<thead><tr><th>구분</th><th>등급</th><th>${lab}<small class="pfm-th-sub">(3M 기준)</small></th><th>1개월 평균</th><th>최근 1주</th><th>변화</th><th>발행액</th></tr></thead>`;
  const fw = m.firmWin || {};
  const fTable = (role, lab) => {
    const rows = firms.filter((f) => f.role === role);
    if (!rows.length) return '';
    // 처음에는 위쪽 몇 줄만 보이고 아래는 흐리게 사라진다. '모두 보기'로 부드럽게 펼친다 (mountPfMarket).
    // 한 번에 17줄이 쭉 나오니 페이지가 길어 보였다 (2026-12-08 사용자).
    return `<div class="pfm-fpane" data-role="${role}"${role === 'con' ? ' hidden' : ''}>
        <div class="pfm-clip">
          <div class="table-wrap rd-table pfm-ftbl"><table>${fHead(lab)}<tbody>${fRows(rows)}</tbody></table></div>
          <div class="pfm-fade" aria-hidden="true"></div>
        </div>
        <div class="pfm-more" hidden><button type="button" class="pfm-more-btn" aria-expanded="false"><span>${rows.length}곳 모두 보기</span><i aria-hidden="true"></i></button></div>
      </div>`;
  };
  const firmSec = firms.length ? `
      <div class="rd-cap"><b>매입확약 기관·시공사별 금리 흐름</b><span>(단위: %, 3개월물 · 금액 가중)</span></div>
      <div class="gm-chips pfm-roles">
        <button type="button" class="gm-chip on" data-role="fin">매입확약 기관</button>
        <button type="button" class="gm-chip" data-role="con">시공사</button>
      </div>
      ${fTable('fin', '매입확약')}${fTable('con', '시공사')}
      <p class="gm-foot">모든 기관을 같은 잣대로 잽니다: 만기는 ${escapeHtml(fw.bucket || '3개월물')}만, '최근 1주'는 모든 기관이 같은 ${escapeHtml(fw.from || '')}~${escapeHtml(fw.to || '')} 5거래일입니다.
        날짜나 만기를 기관마다 다르게 두면 그 사이 시장 금리 변화와 만기 차이가 섞여 등급 순서가 뒤집혀 보입니다.
        그 주에 3개월물 발행이 없으면 '-'이고, 한 달에 3건 미만인 곳은 뺐습니다. 구분·등급은 매입확약 기관별 표와 같은 묶음입니다.</p>` : '';
  const chips = PFM_LINES.map((l, i) => `<button type="button" class="gm-chip pfm-line${i < 2 ? ' on' : ''}" data-k="${l.k}" aria-pressed="${i < 2}"><i style="background:${l.color}"></i>${l.label}</button>`).join('');
  return `
    <section class="rd-sec pfm-sec">
      <h2>PF 전단채 시장</h2>
      <p class="rd-lead">부동산 PF 유동화 전단채가 발행 시점에 얼마에, 얼마나 찍혔는지입니다. 금리는 금액 가중 평균이고,
        매입확약 기관별 표와 같은 기준(발행일~+2영업일 매출 · 만기 8일 이상 · 건당 10억 이상)으로 셉니다.</p>
      <div class="pfm-kpis">
        <div><span>${escapeHtml(pfmMd(last.d))} 발행</span><b>${pfmPct(last.avg)}%</b><em>${pfmEok(last.eok)} · ${gmN(last.n)}건</em></div>
        <div><span>최근 1개월</span><b>${pfmPct(m1.avg)}%</b><em>${pfmEok(m1.eok)} · ${gmN(m1.n)}건</em></div>
        <div><span>CP 91일 대비</span><b class="${spread > 0 ? 'up' : spread < 0 ? 'down' : ''}">${spread == null ? '-' : `${spread > 0 ? '+' : ''}${spread}bp`}</b><em>3개월물 ${bench.avg != null ? `${pfmPct(bench.avg)}%` : '-'} − CP ${bench.cp != null ? pfmPct(bench.cp) : '-'}</em></div>
      </div>
      <div class="rd-cap"><b>일별 추이</b><span>(최근 ${m.days.length}거래일)</span></div>
      <div class="gm-chips pfm-lines"><span class="gm-chip on pfm-self"><i></i>PF 평균</span>${chips}</div>
      <div class="pfm-chart" role="img" aria-label="PF 전단채 일별 발행액과 평균금리"></div>
      <div class="pfm-read"></div>
      ${firmSec}
      <p class="gm-foot">자료: 금융투자협회 단기사채 발행정보(발행 시점 매출), 시장금리는 금투협 최종호가. 신용보강 기관은 신평사 평가의견서·SEIBro. ${escapeHtml(pfmMd(m.asOf))} 거래분까지.</p>
    </section>`;
}

/* 일별 추이 그래프: 막대(발행액)와 선(PF 평균 + 고른 시장금리)을 한 SVG 에. 누르면 그날 값을 아래에 적는다.
 * 2026-12-08 에 5일 이동평균·픽셀 크기로 다시 그려 봤는데, 사용자가 이쪽(일별 선을 그대로 긋는
 * 처음 모양)이 더 눈에 띄고 깔끔하다고 해서 되돌렸다. PF 평균만 검정에서 남색(--pf)으로 바꿨다 -
 * 지도의 PF 사업장 점과 같은 색 계열이고, 어두운 화면에서는 옅은 남색으로 바뀐다. */
function drawPfmChart(sec, m, on) {
  const box = sec.querySelector('.pfm-chart');
  const read = sec.querySelector('.pfm-read');
  const days = m.days;
  const W = 340, H = 190, L = 30, R = 6, T = 8, RH = 118, BT = 138, BH = 44;
  const xs = (i) => L + (days.length === 1 ? 0 : i * (W - L - R) / (days.length - 1));
  const lines = [{ k: 'avg', color: 'var(--pf)', w: 2.4 }, ...PFM_LINES.filter((l) => on[l.k]).map((l) => ({ ...l, w: 1.3 }))];
  const vals = [];
  lines.forEach((l) => days.forEach((d) => { if (d[l.k] != null) vals.push(d[l.k]); }));
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max(0.05, (hi - lo) * 0.08); lo -= pad; hi += pad;
  const ys = (v) => T + (hi - v) / (hi - lo) * RH;
  const path = (k) => {
    let s = '', pen = false;
    days.forEach((d, i) => { const v = d[k]; if (v == null) { pen = false; return; } s += `${pen ? 'L' : 'M'}${xs(i).toFixed(1)},${ys(v).toFixed(1)}`; pen = true; });
    return s;
  };
  const bmax = Math.max(1, ...days.map((d) => d.eok || 0));
  const bw = Math.max(1.2, (W - L - R) / days.length * 0.62);
  const bars = days.map((d, i) => { const h = (d.eok || 0) / bmax * BH; return `<rect x="${(xs(i) - bw / 2).toFixed(1)}" y="${(BT + BH - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="0.6"/>`; }).join('');
  // 눈금: 금리 3~4개, 달 바뀌는 곳에 월
  const step = (hi - lo) > 0.8 ? 0.25 : 0.1;
  let ticks = '';
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks += `<line x1="${L}" x2="${W - R}" y1="${ys(v).toFixed(1)}" y2="${ys(v).toFixed(1)}" class="g"/><text x="${L - 4}" y="${(ys(v) + 3).toFixed(1)}" class="yl">${v.toFixed(step < 0.2 ? 1 : 2)}</text>`;
  let months = '', prev = '';
  days.forEach((d, i) => { const mo = d.d.slice(5, 7); if (mo !== prev) { months += `<text x="${xs(i).toFixed(1)}" y="${H - 1}" class="xl">${Number(mo)}월</text>`; prev = mo; } });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      ${ticks}
      <g class="bars">${bars}</g>
      <text x="${L + 2}" y="${BT + 2}" class="yl bl">발행액 최대 ${pfmEok(bmax)}</text>
      ${lines.slice().reverse().map((l) => `<path d="${path(l.k)}" fill="none" stroke="${l.color}" stroke-width="${l.w}" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`).join('')}
      ${months}
      <line class="cur" x1="0" x2="0" y1="${T}" y2="${BT + BH}" visibility="hidden"/>
    </svg>`;
  const svg = box.querySelector('svg'), cur = box.querySelector('.cur');
  const show = (i) => {
    const d = days[i];
    cur.setAttribute('x1', xs(i)); cur.setAttribute('x2', xs(i)); cur.setAttribute('visibility', 'visible');
    const parts = PFM_LINES.filter((l) => on[l.k] && d[l.k] != null).map((l) => `${l.label} ${pfmPct(d[l.k])}`);
    read.innerHTML = `<b>${escapeHtml(pfmMd(d.d))}</b> 발행 ${pfmEok(d.eok)} · ${gmN(d.n)}건 · PF 평균 <b class="pf">${pfmPct(d.avg)}%</b>${parts.length ? ` · ${escapeHtml(parts.join(' · '))}` : ''}${d.n < 30 ? ' <i>(거래가 적은 날)</i>' : ''}`;
  };
  const pick = (ev) => {
    const r = svg.getBoundingClientRect();
    const x = (ev.clientX - r.left) / r.width * W;
    const i = Math.round((x - L) / ((W - L - R) / Math.max(1, days.length - 1)));
    show(Math.max(0, Math.min(days.length - 1, i)));
  };
  svg.addEventListener('pointerdown', pick);
  svg.addEventListener('pointermove', (ev) => { if (ev.pointerType === 'mouse' || ev.buttons) pick(ev); });
  show(days.length - 1);
}

function mountPfMarket(root) {
  const sec = root.querySelector('.pfm-sec');
  const m = state.pfMarket;
  if (!sec || !m) return;
  const on = { cd: true, cp: true, msb: false, ktb3: false, aa: false };
  drawPfmChart(sec, m, on);
  sec.querySelectorAll('.pfm-line').forEach((c) => c.addEventListener('click', () => {
    on[c.dataset.k] = !on[c.dataset.k];
    c.classList.toggle('on', on[c.dataset.k]);
    c.setAttribute('aria-pressed', String(on[c.dataset.k]));
    drawPfmChart(sec, m, on);
  }));
  sec.querySelectorAll('.pfm-roles .gm-chip').forEach((c) => c.addEventListener('click', () => {
    sec.querySelectorAll('.pfm-roles .gm-chip').forEach((x) => x.classList.toggle('on', x === c));
    sec.querySelectorAll('.pfm-fpane').forEach((p) => { p.hidden = p.dataset.role !== c.dataset.role; if (!p.hidden) pfmSetupClip(p); });
  }));
  sec.querySelectorAll('.pfm-fpane').forEach((p) => { if (!p.hidden) pfmSetupClip(p); });
}

/* 기관 표 접기: 위쪽 PFM_PEEK 줄 + 다음 줄 윗부분만 보이고 아래는 흐리게 사라진다.
 * 높이는 실제 줄 위치를 재서 정한다(글자 크기·화면 폭에 따라 줄 높이가 다르다).
 * 숨겨진 탭(시공사)은 재 볼 수 없어 탭을 열 때 잰다. */
const PFM_PEEK = 6;
function pfmSetupClip(pane) {
  if (pane._clip) return;
  const tbl = pane.querySelector('.pfm-ftbl');
  const rows = tbl ? tbl.querySelectorAll('tbody tr') : [];
  const more = pane.querySelector('.pfm-more');
  const fade = pane.querySelector('.pfm-fade');
  if (!tbl || rows.length <= PFM_PEEK + 1) { if (fade) fade.hidden = true; pane._clip = true; return; }
  const peekH = () => Math.round(rows[PFM_PEEK].getBoundingClientRect().top - tbl.getBoundingClientRect().top + 22);
  rows.forEach((r, i) => { if (i >= PFM_PEEK) { r.classList.add('extra'); r.style.setProperty('--i', String(i - PFM_PEEK)); } });
  tbl.classList.add('clip');
  tbl.style.maxHeight = `${peekH()}px`;
  more.hidden = false;
  const btn = more.querySelector('button'), label = btn.querySelector('span');
  const total = rows.length;
  btn.addEventListener('click', () => {
    const open = tbl.classList.contains('open');
    if (!open) {
      tbl.style.maxHeight = `${tbl.scrollHeight}px`;
      tbl.classList.add('open');
      pane.classList.add('open');
      btn.setAttribute('aria-expanded', 'true');
      label.textContent = '접기';
      const done = (e) => { if (e.propertyName !== 'max-height') return; tbl.removeEventListener('transitionend', done); if (tbl.classList.contains('open')) tbl.style.maxHeight = 'none'; };
      tbl.addEventListener('transitionend', done);
    } else {
      tbl.style.maxHeight = `${tbl.scrollHeight}px`;
      void tbl.offsetHeight;                 // 지금 높이에서 출발해야 접히는 게 보인다
      tbl.classList.remove('open');
      pane.classList.remove('open');
      tbl.style.maxHeight = `${peekH()}px`;
      btn.setAttribute('aria-expanded', 'false');
      label.textContent = `${total}곳 모두 보기`;
      // 펼친 채 아래까지 내려왔으면 표 머리가 보이게 끌어올린다
      const top = tbl.getBoundingClientRect().top;
      if (top < 60) window.scrollBy({ top: top - 90, behavior: 'smooth' });
    }
  });
  pane._clip = true;
}

/* ---- '오늘' 표시: 우리 화면에 처음 뜬 지 24시간 안 (build-radar-view.ps1 의 seen) ---- */
function isTodaySeen(s) { const t = Date.parse(s || ''); return !!t && Date.now() - t < 864e5; }
function radarToday() {
  const r = state.radar || {};
  const news = Array.isArray(r.news) ? r.news : [];
  const ps = Array.isArray(r.presale) ? r.presale : [];
  return {
    n: news.filter((a) => a.kind !== 'extend' && isTodaySeen(a.seen)).length,
    x: news.filter((a) => a.kind === 'extend' && isTodaySeen(a.seen)).length,
    p: ps.filter((a) => isTodaySeen(a.seen)).length,
  };
}
function radarTodayCount() { const t = radarToday(); return t.n + t.x + t.p; }
/* ================= PF 레이더 ================= */

/* 채권동향 글 화면과 같은 결로 그린다 (사용자 피드백 2026-11-04):
 * 카드 상자 대신 하얀 바탕 한 장, 큰 굵은 소제목, 표 제목 옆 오른쪽에 작은 단위, 차콜 머리글 표.
 * '부동산 PF 업계 동향'은 기사마다 카드 하나 - 누르면 그 자리에서 펼쳐지고, 내려가면 차례로 떠오른다.
 * 펼침 단추는 표 아래 한 줄에 작은 알약으로 모은다 (줄마다 넓게 띄우면 산만하다).
 * 분양 표는 미달률·경쟁률 칸을 누르면 주택형별 결과가 그 아래 펼쳐진다. */
function renderRadarSlide(r) {
  const n = (v, d = 0) => (v == null || v === '' ? '-' : Number(v).toLocaleString('ko-KR', { maximumFractionDigits: d, minimumFractionDigits: d }));
  const md = (s) => (s ? s.slice(5).replace('-', '/') : '');
  const mdKo = (s) => (s ? `${Number(s.slice(5, 7))}월 ${Number(s.slice(8, 10))}일` : '');
  const arr = (x) => (Array.isArray(x) ? x : []);
  const cap = (title, unit) => `<div class="rd-cap"><b>${title}</b>${unit ? `<span>(단위: ${unit})</span>` : ''}</div>`;
  const tool = (key, label) => `<button type="button" class="rd-tool" data-panel="${key}">${label}<i aria-hidden="true"></i></button>`;
  const panel = (key, html) => `<div class="rd-panel" data-panel="${key}" hidden>${html}</div>`;

  // ---- 부동산 PF 업계 동향 ----
  // 신규 / 만기연장을 단추로 나눠 본다 (의미가 다르다: 새 돈이 들어온 딜 vs 시간을 번 딜).
  // 기사는 검은 카드 - 사용자가 '이번 주 최대 딜' 카드의 결을 좋아해서 전부 그 결로 (2026-11-04).
  // 누르면 그 카드 안에서 펼쳐지고, 내려가면 차례로 떠오른다(mountMotion).
  const KIND = { new: ['신규', 'new'], extend: ['만기연장', 'ext'] };
  const news = arr(r.news);
  const row = (a, k) => (arr(a.table).find((x) => x[0] === k) || [])[1] || '';
  const chipsOf = (a) => [
    row(a, '대출 약정액') && `대출 ${row(a, '대출 약정액')}`,
    row(a, '변경 만기') && `만기 ${row(a, '변경 만기').replace(/\s*\(.*\)$/, '')}`,
    row(a, '신용등급') && row(a, '신용등급').replace(/\s*\(.*\)$/, ''),
    (row(a, '첫 발행').match(/연 [\d.]+%/) || [])[0],
    row(a, '시공사') && row(a, '시공사').split(',')[0],
  ].filter(Boolean).slice(0, 4);
  const art = (a) => {
    const k = KIND[a.kind] || ['PF', 'new'];
    const tbl = arr(a.table).length
      ? `<dl class="rd-kv">${a.table.map((x) => `<dt>${escapeHtml(x[0])}</dt><dd>${escapeHtml(x[1])}</dd>`).join('')}</dl>` : '';
    const chips = chipsOf(a);
    return `
      <details class="rd-art ${k[1]}"${a.id ? ` data-id="${escapeHtml(a.id)}"` : ''}>
        <summary>
          <span class="rd-a-top"><span class="rd-kind ${k[1]}">${k[0]}</span><span class="rd-date">${mdKo(a.date)}</span>${isTodaySeen(a.seen) ? '<span class="rd-new">NEW</span>' : ''}</span>
          <span class="rd-a-hl">${escapeHtml(a.headline)}</span>
          ${chips.length ? `<span class="rd-a-chips">${chips.map((c) => `<span>${escapeHtml(c)}</span>`).join('')}</span>` : ''}
        </summary>
        <div class="rd-art-body">
          ${arr(a.body).map((t) => `<p>${escapeHtml(t)}</p>`).join('')}
          ${tbl}
          ${arr(a.sources).length ? `<p class="rd-src">자료: ${escapeHtml(a.sources.join(', '))}</p>` : ''}
          ${a.id ? `<button type="button" class="rd-share" data-share="${escapeHtml(a.id)}" data-hl="${escapeHtml(a.headline)}"><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M12 3v12M7 8l5-5 5 5M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>공유하기</button>` : ''}
        </div>
      </details>`;
  };
  let newsSec = '';
  if (news.length) {
    const lists = { new: news.filter((a) => a.kind !== 'extend'), extend: news.filter((a) => a.kind === 'extend') };
    // 제목 금액: 'PF 3200억', 'PF 3조7000억', 'PF 3조7000억 중 6000억' (앞의 것이 대출 총액).
    const amtOf = (a) => { const m = String(a.headline || '').match(/PF (?:(\d+)조)?(?:([\d,]+)억)?/); if (!m || (!m[1] && !m[2])) return 0; return Number(m[1] || 0) * 10000 + Number((m[2] || '0').replace(/,/g, '')); };
    const eokTxt = (v) => (v >= 10000 ? `${Math.floor(v / 10000)}조${v % 10000 ? ` ${n(v % 10000)}억` : ''}` : `${n(v)}억`);
    const subjOf = (a) => String(a.headline || '').split(',')[0];
    const sumNew = lists.new.reduce((s, a) => s + amtOf(a), 0);
    const big = [...lists.new].sort((x, y) => amtOf(y) - amtOf(x))[0];
    const topNew = big && amtOf(big) ? `${subjOf(big)} ${eokTxt(amtOf(big))}` : '';
    const exM = lists.extend.map((a) => { const m = String(a.headline || '').match(/(\d+)개월 연장/); return m ? Number(m[1]) : 0; }).filter(Boolean);
    const avgExt = exM.length ? exM.reduce((s, x) => s + x, 0) / exM.length : 0;
    const lastExt = lists.extend[0] ? subjOf(lists.extend[0]) : '';
    const pane = (key) => {
      const items = lists[key];
      if (!items.length) return `<div class="rd-kpane" data-kind="${key}"${key === 'new' ? '' : ' hidden'}><p class="rd-empty">최근 45일에 해당 기사가 없습니다.</p></div>`;
      // 처음 5건만. 나머지는 '더 보기' 를 누르면 카드가 차례로 떠오른다(mountMotion 이 숨은 카드도 지켜본다).
      const head = items.slice(0, 5), tail = items.slice(5);
      return `<div class="rd-kpane" data-kind="${key}"${key === 'new' ? '' : ' hidden'}>
        <div class="rd-arts">${head.map(art).join('')}</div>
        ${tail.length ? `${panel(`news-more-${key}`, `<div class="rd-arts">${tail.map(art).join('')}</div>`)}<div class="rd-tools rd-more-bar">${tool(`news-more-${key}`, `기사 ${tail.length}건 더 보기`)}</div>` : ''}
      </div>`;
    };
    newsSec = `
      <section class="rd-sec">
        <h2>부동산 PF 업계 동향</h2>
        <p class="rd-lead">신용평가사 공개 평가의견서와 금융투자협회 발행 내역을 바탕으로 기사 형식으로 작성한 내용입니다.</p>
        <div class="rd-kinds">
          <button type="button" class="rd-kcard on" data-kind="new">
            <span class="rd-kc-kick">NEW DEALS</span>
            <span class="rd-kc-t">신규 <b>${lists.new.length}</b>건</span>
            <span class="rd-kc-s">${sumNew ? `대출 약정 합계 ${eokTxt(sumNew)}원` : ''}</span>
            ${topNew ? `<span class="rd-kc-s2">최대 ${escapeHtml(topNew)}</span>` : ''}
          </button>
          <button type="button" class="rd-kcard ext" data-kind="extend">
            <span class="rd-kc-kick">MATURITY EXTENSION</span>
            <span class="rd-kc-t">만기연장 <b>${lists.extend.length}</b>건</span>
            <span class="rd-kc-s">${avgExt ? `평균 ${avgExt.toFixed(1)}개월 연장` : ''}</span>
            ${lastExt ? `<span class="rd-kc-s2">최근 ${escapeHtml(lastExt)}</span>` : ''}
          </button>
        </div>
        ${pane('new')}${pane('extend')}
      </section>`;
  }

  // ---- 시공사 신용 온도계 ----
  // 금리(시공사별 평균 발행금리)는 full 전용 - lite 묶음에는 값이 없어 칸째 뺀다.
  const showRate = arr(r.builders).some((b) => b.rate != null);
  const bRows = arr(r.builders).map((b) => `
    <tr>
      <td>${escapeHtml(b.name)}</td>
      <td class="num">${n(b.spcs)}</td>
      <td class="num">${n(b.outstanding)}</td>
      ${showRate ? `<td class="num">${b.rate ? n(b.rate, 2) : '-'}</td>` : ''}
      <td class="num${b.triggers ? ' up' : ''}">${b.triggers ? `${b.triggers}${b.triggerExposure ? `<small>${n(b.triggerExposure)}</small>` : ''}` : '-'}</td>
      <td class="num${b.extended || b.downgraded ? ' up' : ''}">${b.extended || b.downgraded ? `${b.extended || 0}/${b.downgraded || 0}` : '-'}</td>
    </tr>`);
  const bHead = `<thead><tr><th>시공사</th><th>SPC</th><th>잔액</th>${showRate ? '<th>금리</th>' : ''}<th>트리거</th><th>연장/강등</th></tr></thead>`;
  const bTable = (rows) => `<div class="table-wrap rd-table rd-bld"><table>${bHead}<tbody>${rows.join('')}</tbody></table></div>`;
  const trig = arr(r.builders).filter((b) => b.triggers && b.triggerText).map((b) => `
    <li><b>${escapeHtml(b.name)}</b> <span>${b.triggers}곳${b.triggerExposure ? ` · 잔액 ${n(b.triggerExposure)}억원` : ''}</span><p>${escapeHtml(b.triggerText)}</p></li>`).join('');
  const dartRows = arr(r.dart).map((d) => `
    <tr><td>${escapeHtml(d.name)}</td><td class="num">${n(d.total)}</td>
      <td class="num">${d.pfLimit ? n(d.pfLimit) : '-'}</td><td class="num">${d.pfUnused != null && d.pfLimit ? n(d.pfUnused) : '-'}</td>
      <td class="num">${md(d.date)}</td></tr>`).join('');
  const bTools = [
    bRows.length > 12 ? tool('bld-more', `시공사 ${bRows.length - 12}곳 더`) : '',
    trig ? tool('bld-trig', '트리거 문구') : '',
    dartRows ? tool('bld-dart', 'DART 채무보증') : '',
  ].filter(Boolean).join('');
  const bldSec = bRows.length ? `
    <section class="rd-sec">
      <h2>시공사 신용 온도계</h2>
      <ul class="rd-legend">
        <li><b>잔액</b> 시공사가 시공하거나 신용보강한 PF 유동화 SPC의 전자단기사채 발행 잔액</li>
        ${showRate ? '<li><b>금리</b> 최근 60일 발행분의 잔액 가중 평균</li>' : ''}
        <li><b>트리거</b> 시공사 신용등급이 떨어지면 조기상환·추가 보강 의무가 생기는 SPC 수 (아래 작은 숫자는 그 잔액)</li>
        <li><b>연장/강등</b> 최근 평가의견서에서 대출 만기 연장이 확인된 SPC 수 / 등급이 내려간 SPC 수</li>
      </ul>
      ${cap('시공사별 PF 유동화 현황', showRate ? '억원, %' : '억원')}
      ${bTable(bRows.slice(0, 12))}
      ${bTools ? `<div class="rd-tools">${bTools}</div>` : ''}
      ${bRows.length > 12 ? panel('bld-more', bTable(bRows.slice(12))) : ''}
      ${trig ? panel('bld-trig', `<ul class="rd-trig">${trig}</ul>`) : ''}
      ${dartRows ? panel('bld-dart', `${cap('시공사 채무보증 (최근 공시)', '억원')}
        <div class="table-wrap rd-table"><table><thead><tr><th>시공사</th><th>보증잔액</th><th>PF한도</th><th>미사용</th><th>공시</th></tr></thead><tbody>${dartRows}</tbody></table></div>`) : ''}
    </section>` : '';

  // ---- 분양 성과 레이더 ----
  const ps = r.presaleStat || { total: 0, short: 0 };
  const typeLabel = (t) => { const m = String(t || '').match(/^0*(\d+)(?:\.\d+)?([A-Z]*)/); return m ? `${m[1]}${m[2]}` : String(t || ''); };
  const pRows = arr(r.presale).map((p) => {
    const types = arr(p.types);
    let res;
    if (p.result === '미달') {
      const pct = p.supply ? (p.short / p.supply * 100) : null;
      res = `${pct != null ? `${n(pct, 1)}%` : '미달'}${types.length ? '<i aria-hidden="true"></i>' : ''}<small>(${n(p.short)}세대)</small>`;
    } else {
      res = (p.rate1 ? `${n(p.rate1, 1)} : 1` : '마감') + (types.length ? '<i aria-hidden="true"></i>' : '');
    }
    const detail = types.length ? `
      <tr class="rd-types" hidden><td colspan="5">
        <table class="rd-typetbl"><thead><tr><th>주택형</th><th>공급</th><th>1순위 접수</th><th>결과</th></tr></thead><tbody>
        ${types.map((t) => `<tr${t.short ? ' class="sh"' : ''}><td>${escapeHtml(typeLabel(t.type))}</td><td>${n(t.supply)}</td><td>${n(t.req1)}</td>
          <td>${t.short ? `미달 ${n(t.short)}세대` : (t.rate1 ? `${n(t.rate1, 2)} : 1` : '마감')}</td></tr>`).join('')}
        </tbody></table></td></tr>` : '';
    // 청약일(1순위). 공고일로 찍으면 12월 초 청약 단지가 11월로 보여 12월 결과가 없어 보였다.
    return `<tr><td class="num">${md(p.rank1 || p.notice)}</td><td>${p.area ? `(${escapeHtml(p.area)}) ` : ''}${escapeHtml(p.name)}${isTodaySeen(p.seen) ? ' <span class="rd-new">NEW</span>' : ''}</td>
      <td>${escapeHtml(p.builder || '-')}</td><td class="num">${n(p.supply)}</td>
      <td class="num rd-res${p.result === '미달' ? ' up' : ''}${types.length ? ' can' : ''}">${res}</td></tr>${detail}`;
  });
  const pHead = '<thead><tr><th>청약</th><th>단지</th><th>시공사</th><th>공급</th><th>미달률 · 경쟁률</th></tr></thead>';
  const pTable = (rows) => `<div class="table-wrap rd-table rd-ps"><table>${pHead}<tbody>${rows.join('')}</tbody></table></div>`;
  const psSec = pRows.length ? `
    <section class="rd-sec">
      <h2>분양 성과 레이더</h2>
      <p class="rd-lead">최근 60일 민영 아파트 ${n(ps.total)}곳 중 1·2순위에서 세대가 남은 곳 ${n(ps.short)}곳${ps.total ? ` (${Math.round(ps.short / ps.total * 100)}%)` : ''}.
        미달률은 공급 세대 대비 1·2순위 마감 후 남은 세대 비율입니다. 결과 칸을 누르면 주택형별 결과가 열립니다.</p>
      ${cap('민영 아파트 청약 결과', '세대')}
      ${pTable(pRows.slice(0, 12))}
      ${pRows.length > 12 ? `<div class="rd-tools">${tool('ps-more', `${pRows.length - 12}곳 더 보기`)}</div>${panel('ps-more', pTable(pRows.slice(12)))}` : ''}
    </section>` : '';

  const mapSec = renderGeoSection(r.geo) + renderUnsoldSection(r.unsold);
  // 맨 위: 오늘 새로 들어온 것 한 줄 + (발행 주간이면) 이번 주 채권동향 카드
  const td = radarToday();
  const todayLine = (td.n + td.x + td.p)
    ? `<div class="rd-today"><i></i><b>오늘</b>${[td.n && `신규 ${td.n}`, td.x && `만기연장 ${td.x}`, td.p && `청약 결과 ${td.p}`].filter(Boolean).join(' · ')}</div>`
    : `<div class="rd-today quiet"><i></i><b>오늘</b>새로 들어온 소식은 아직 없습니다 · 매일 아침 업데이트</div>`;
  const wk = (state.index || [])[0];
  const weekCard = wk && isFresh(wk.date) ? `
    <a class="rd-week" href="#/p/${encodeURIComponent(wk.slug)}">
      <span class="rd-week-k">이번 주 채권동향 · ${formatDate(wk.date)}</span>
      <span class="rd-week-t">${escapeHtml(wk.title)}</span>
      ${wk.summary ? `<span class="rd-week-s">${escapeHtml(wk.summary)}</span>` : ''}
      <span class="rd-week-m">읽기 ›</span>
    </a>` : '';
  const pfmSec = renderPfMarketSection(state.pfMarket);
  return `<div class="rd-sheet">${todayLine}${newsSec}${pfmSec}${mapSec}${psSec}${bldSec}
    <p class="rd-foot">신용평가사(NICE·한국신용평가·한국기업평가) 공개 평가의견서, 금융투자협회 단기사채 발행정보, DART, 청약홈을 자동으로 읽어 매일 갱신합니다. 해석이 틀릴 수 있으니 중요한 판단은 원문을 확인하세요.</p></div>`;
}

/* 레이더 화면의 단추들: 펼침 알약, 머리 기사, 분양 결과 칸 */
function mountRadar(root) {
  const sheet = root.querySelector('.rd-sheet');
  if (!sheet) return;
  sheet.addEventListener('click', (e) => {
    // 기사 공유: 휴대폰은 공유창(카톡 등), PC 는 링크 복사. 받은 사람이 링크를 누르면
    // 잠금 화면을 거쳐 그 기사가 펼쳐진 채로 열린다(#/x/radar/<id>). 구독 안 한 사람은 신청 화면으로.
    const sh = e.target.closest('.rd-share');
    if (sh) {
      e.preventDefault();
      const url = `${location.origin}${location.pathname}#/x/radar/${encodeURIComponent(sh.dataset.share)}`;
      const text = `[PF 레이더] ${sh.dataset.hl}`;
      if (navigator.share) {
        navigator.share({ title: 'PF 레이더 · 주간 채권동향', text, url }).catch(() => { /* 사용자가 닫음 */ });
      } else if (navigator.clipboard) {
        navigator.clipboard.writeText(`${text}\n${url}`).then(() => toast('기사 링크를 복사했습니다. 카톡에 붙여넣으세요.'), () => toast('복사하지 못했습니다'));
      } else {
        window.prompt('아래 링크를 복사하세요', `${text}\n${url}`);
      }
      return;
    }
    const kb = e.target.closest('.rd-kinds .rd-kcard');
    if (kb) {
      const sec = kb.closest('.rd-sec');
      sec.querySelectorAll('.rd-kinds .rd-kcard').forEach((x) => x.classList.toggle('on', x === kb));
      sec.querySelectorAll('.rd-kpane').forEach((x) => { x.hidden = x.dataset.kind !== kb.dataset.kind; });
      return;
    }
    const t = e.target.closest('.rd-tool');
    if (t) {
      const sec = t.closest('.rd-sec');
      const p = sec && sec.querySelector(`.rd-panel[data-panel="${t.dataset.panel}"]`);
      if (!p) return;
      const open = p.hidden;
      // 한 섹션에서 펼침은 하나만 - 여러 개가 한꺼번에 열리면 무엇을 눌렀는지 헷갈린다.
      sec.querySelectorAll('.rd-panel').forEach((x) => { x.hidden = true; });
      sec.querySelectorAll('.rd-tool').forEach((x) => x.classList.remove('on'));
      p.hidden = !open;
      t.classList.toggle('on', open);
      // 기사 '더 보기' 는 펼치면 '접기' 로 바뀌고, 접으면 목록 머리로 돌아간다 (길게 내려간 자리에 남지 않게)
      if (t.closest('.rd-more-bar')) {
        if (!t.dataset.label) t.dataset.label = t.firstChild.textContent;
        t.firstChild.textContent = open ? '접기' : t.dataset.label;
        if (!open) (t.closest('.rd-kpane') || sec).scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
      return;
    }
    const res = e.target.closest('td.rd-res.can');
    if (res) {
      const next = res.parentElement.nextElementSibling;
      if (next && next.classList.contains('rd-types')) {
        next.hidden = !next.hidden;
        res.classList.toggle('on', !next.hidden);
      }
    }
  });
}

/* 상시 페이지 본문을 카드로 나눈다.
 *
 * 마크다운은 h2 로만 나뉘어 있어 그대로 두면 글자만 길게 이어진다.
 * 발행글 목록의 하얀 상자처럼 덩어리를 지어 주면 훑기가 쉬워진다.
 * 마크다운 문법을 늘리는 대신 그린 뒤에 묶는다 - 본문 쓰는 쪽은 그대로 둔다. */
function groupIntoCards(root) {
  const prose = root.querySelector('.prose');
  if (!prose) return;

  const kids = [...prose.children];
  if (!kids.some((el) => el.tagName === 'H2')) return;

  const frag = document.createDocumentFragment();
  let card = null;
  let fold = null;   // 카드 안의 h3 은 눌러서 펴는 상세로 접는다
  for (const el of kids) {
    if (el.tagName === 'H2') {
      card = document.createElement('section');
      card.className = 'pcard';
      fold = null;
      frag.appendChild(card);
      card.appendChild(el);
      continue;
    }
    if (el.tagName === 'H3' && card) {
      // 항목마다 접었다 편다. 다 펴 두면 표 밑으로 글이 한없이 이어져
      // 무엇이 있는지 한눈에 안 들어온다.
      fold = document.createElement('details');
      fold.className = 'pfold';
      const sum = document.createElement('summary');
      sum.innerHTML = el.innerHTML;
      fold.appendChild(sum);
      card.appendChild(fold);
      continue;
    }
    (fold || card || frag).appendChild(el);
  }
  prose.appendChild(frag);
}

/* 세 화면을 가로로 늘어놓고 스크롤 스냅으로 넘긴다.
 *
 * 직접 손가락을 따라가게 만들지 않는다. 브라우저의 가로 스크롤에 맡기면
 * 관성과 튕김이 공짜로 따라오고, 세로 스크롤과의 충돌도 브라우저가
 * 알아서 가른다. 손으로 만들면 그 둘을 다 흉내내야 하고 늘 어설프다.
 *
 * 각 화면은 자기 세로 스크롤을 따로 갖는다. 그래서 용어 노트를 아래까지
 * 읽다가 옆으로 넘겨도 채권동향은 보던 자리에 그대로 있다. */
function mountDeck() {
  const deck = els.view.querySelector('.deck');
  if (!deck) return;

  const slugs = tabList().map((t) => t.slug);

  // 지금 보고 있는 칸을 이름표에 반영한다.
  //
  // requestAnimationFrame 을 쓰면 안 된다. 화면이 그려지지 않는 상태
  // (다른 탭에 가려짐 등)에서는 아예 불리지 않아 이름표가 멈춘다.
  // 타이머는 상황을 타지 않는다.
  let timer = null;
  const sync = () => {
    const i = Math.round(deck.scrollLeft / deck.clientWidth);
    const slug = slugs[Math.max(0, Math.min(slugs.length - 1, i))];
    if (slug === state.tab) return;
    state.tab = slug;
    markTab(slug);
    // 마지막 칸에서는 화살표를 뒤집는다. 더 갈 데가 없는데 오른쪽을
    // 가리키고 있으면 눌러도 아무 일이 없어 고장난 것처럼 보인다.
    // 양 끝에서는 그쪽 화살표를 흐리게 한다. 눌러도 갈 데가 없는데
    // 멀쩡히 떠 있으면 고장난 것처럼 보인다.
    const prev = els.view.querySelector('.navbtn.prev');
    const nxt  = els.view.querySelector('.navbtn.next');
    if (prev) prev.classList.toggle('off', i <= 0);
    if (nxt)  nxt.classList.toggle('off', i >= slugs.length - 1);
    document.title = (slug === 'posts' || slug === 'radar')
      ? SITE_NAME
      : `${(tabList().find((p) => p.slug === slug) || {}).title} · ${SITE_NAME}`;
    // 뒤로가기로 돌아올 자리를 남긴다. 히스토리를 쌓지는 않는다 -
    // 쌓으면 옆으로 몇 번 넘긴 만큼 뒤로가기를 눌러야 사이트를 빠져나간다.
    const hash = slug === slugs[0] ? '#/' : `#/x/${encodeURIComponent(slug)}`;
    if (location.hash !== hash) history.replaceState(null, '', hash);
  };

  deck.addEventListener('scroll', () => {
    clearTimeout(timer);
    timer = setTimeout(sync, 60);
  }, { passive: true });

  // 이름표를 누르면 그 칸으로 간다.
  els.view.querySelectorAll('.dtab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const to = slugs.indexOf(btn.dataset.slug);
      if (to < 0) return;
      // 넘어가는 동안 이름표가 앞 칸들을 하나씩 거치며 깜빡이지 않게
      // 누른 것을 먼저 켠다. 스크롤이 멈추면 sync() 가 같은 값으로 맞춘다.
      markTab(btn.dataset.slug);
      deck.scrollTo({ left: to * deck.clientWidth, behavior: 'smooth' });
    });
  });

  // 화살표를 누르면 다음 칸으로. 마지막이면 처음으로 돌아간다.
  els.view.querySelectorAll('.navbtn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const i = Math.round(deck.scrollLeft / deck.clientWidth);
      const to = btn.dataset.dir === 'next' ? i + 1 : i - 1;
      if (to < 0 || to >= slugs.length) return;
      deck.scrollTo({ left: to * deck.clientWidth, behavior: 'smooth' });
    });
  });

  // 처음 열 때는 주소가 가리키는 칸에서 시작한다. 애니메이션 없이 바로.
  const start = slugs.indexOf(state.tab);
  if (start > 0) deck.scrollLeft = start * deck.clientWidth;

  // 화살표 흐림 상태를 처음에도 맞춰 둔다. sync() 는 칸이 바뀔 때만
  // 도는데, 첫 화면에서는 바뀐 것이 없어 왼쪽 화살표가 멀쩡히 남는다.
  const i0 = Math.max(0, start);
  const p0 = els.view.querySelector('.navbtn.prev');
  const n0 = els.view.querySelector('.navbtn.next');
  if (p0) p0.classList.toggle('off', i0 <= 0);
  if (n0) n0.classList.toggle('off', i0 >= slugs.length - 1);
}

function markTab(slug) {
  els.view.querySelectorAll('.dtab').forEach((b) => {
    const on = b.dataset.slug === slug;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}

/* 주소로 바로 들어온 경우(#/x/glossary)는 그 칸에서 시작하도록
 * 목록 전체를 그리고 자리만 옮긴다. 별도 화면으로 그리지 않는다 -
 * 그러면 옆으로 넘길 이웃이 없어진다. */
function renderPage(slug, item) {
  // 제도·레이더처럼 state.pages 밖에서 오는 칸도 주소로 바로 열 수 있어야 한다.
  if (!tabList().some((t) => t.slug === slug)) { location.hash = '#/'; return; }
  renderList(slug);
  if (item) openRadarArticle(item);
}

/* 레이더의 기사 하나를 펼치고 그 자리로 옮긴다. '더 보기' 안에 접혀 있으면 그것도 연다.
 * 덱이 칸을 옮긴 뒤에 재야 위치가 맞아서 한 박자 늦게 움직인다. */
function openRadarArticle(id) {
  const el = [...els.view.querySelectorAll('.rd-art[data-id]')].find((d) => d.dataset.id === id);
  if (!el) return;
  // 단추 뒤에 접힌 칸(.rd-panel)이나 숨겨 둔 머리 기사 자리에 있으면 그것부터 연다.
  const pnl = el.closest('.rd-panel');
  if (pnl) { pnl.hidden = false; const sec = pnl.closest('.rd-sec'); const btn = sec && sec.querySelector(`.rd-tool[data-panel="${pnl.dataset.panel}"]`); if (btn) btn.classList.add('on'); }
  const kp = el.closest('.rd-kpane');
  if (kp && kp.hidden) { const kb = kp.closest('.rd-sec').querySelector(`.rd-kinds .rd-kcard[data-kind="${kp.dataset.kind}"]`); if (kb) kb.click(); }
  el.open = true;
  el.classList.add('rd-hit');
  setTimeout(() => el.scrollIntoView({ block: 'start', behavior: 'smooth' }), 120);
  // 펼친 뒤에는 주소를 칸 주소로 돌려 둔다. 그대로 두면 새로 고칠 때마다 같은 기사로 다시 끌려간다.
  setTimeout(() => history.replaceState(null, '', '#/x/radar'), 600);
}

/* 전단채 두 표만 그 자리에서 최신 것으로 바꿔 준다.
 *
 * 글의 표는 그 주의 기록이라 지우지 않는다. 원본을 들고 있다가 되돌린다.
 * 표 위에 '그 주 / 전일 기준' 두 칸짜리 스위치를 두고 누르면 표만 갈린다.
 * 서식이 같으므로 눈이 같은 자리에서 숫자만 따라가면 된다.
 *
 * 가장 최근 글에서만 켠다. 몇 달 전 글 옆에 오늘 숫자를 놓으면 그 글을
 * 읽는 맥락과 어긋나 오히려 헷갈린다.
 *
 * 확약기관별·시공사별은 full 로 푼 pages.enc.json 에만 들어 있다.
 * 굽는 쪽에서 등급을 갈랐으므로 여기서 따로 볼 것이 없다 - lite 로 열면
 * state.latest 에 그 표가 아예 없어서 스위치가 안 생긴다. */
const LATEST_SWAP = [
  { key: 'fin', head: '매입확약 기관별 유동화 전단채' },
  { key: 'con', head: '시공사 신용보강별 유동화 전단채' },
];

function mountLatestSwap(root, meta) {
  const L = state.latest;
  if (!L || !(L.tables || []).length) return;
  // 가장 최근 글인가. index 는 최신순으로 들어온다.
  if (!state.index.length || state.index[0].slug !== meta.slug) return;

  const byKey = {};
  for (const t of L.tables) if (t.key) byKey[t.key] = t;

  for (const spec of LATEST_SWAP) {
    const fresh = byKey[spec.key];
    if (!fresh) continue;
    // 표마다 제 기준일이 있다. 전단채는 금리와 갱신 주기가 달라서
    // 하나로 뭉뚱그리면 최신인데도 스위치가 안 뜬다.
    //
    // 기준일을 글 날짜와 견주지 않는다. 글의 date 는 예고하는 주의 월요일인데
    // 표가 담는 것은 그 전 주(월~금)라 애초에 서로 다른 것을 비교하게 된다.
    // 두 번 그것 때문에 스위치가 통째로 사라졌다. 최신 표는 늘 '최근 7일'
    // 이라 지나간 주의 표보다 오래될 수 없으므로 그냥 띄운다.
    const asOf = fresh.asOf || L.asOf || '';

    const head = [...root.querySelectorAll('.prose > p')]
      .find((p) => p.textContent.trim().startsWith(spec.head));
    if (!head) continue;
    const wrap = head.nextElementSibling;
    if (!wrap || !wrap.classList.contains('table-wrap')) continue;

    const original = wrap.innerHTML;
    const holder = document.createElement('div');
    holder.innerHTML = renderMarkdown(fresh.table);
    const freshWrap = holder.querySelector('.table-wrap');
    if (!freshWrap) continue;

    // 원본을 여기에 매달아 둔다. 발행내역 상세가 글보다 늦게 도착해서
    // 건수 버튼을 나중에 다는데, 그때 원본을 다시 떠야 하기 때문이다.
    wrap._weekHtml = original;
    // 열 수도 같이 들고 있는다. 최신 표는 1~2M 이 1M·2M 로 갈려 열이 하나 늘기도
    // 하는데, 안쪽만 갈고 data-cols 를 그대로 두면 7열 규칙으로 8열을 그려 넘쳤다.
    const weekCols = wrap.dataset.cols;

    const sw = document.createElement('div');
    sw.className = 'tswitch';
    // 한 번 눌러 본 사람에게는 테두리를 돌리지 않는다. 있는 줄 알고 나면
    // 계속 도는 것이 읽는 데 방해가 된다. 다만 기준일이 바뀌면 다시 돌린다 -
    // 안 그러면 첫 클릭 뒤로 새 자료가 와도 영영 조용해진다.
    if (swapSeen(asOf)) sw.classList.add('seen');
    sw.innerHTML = `
      <button type="button" class="on" data-v="week">해당 주차</button>
      <button type="button" data-v="new"><span>최신 <b>${escapeHtml(shortDate(asOf))}</b></span></button>`;
    head.after(sw);

    sw.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn || btn.classList.contains('on')) return;
      markSwapSeen(asOf);
      for (const s of document.querySelectorAll('.tswitch')) s.classList.add('seen');
      const toFresh = btn.dataset.v === 'new';
      for (const b of sw.querySelectorAll('button')) b.classList.toggle('on', b === btn);
      wrap.innerHTML = toFresh ? freshWrap.innerHTML : wrap._weekHtml;
      wrap.dataset.cols = toFresh ? freshWrap.dataset.cols : weekCols;
      wrap.classList.toggle('is-fresh', toFresh);
      // innerHTML 을 갈면 버튼에 걸어 둔 것이 다 날아간다. 다시 단다.
      // 구간이 다르면 펼칠 목록도 다르므로 짝이 맞는 상세를 준다.
      mountSpcToggles(wrap, toFresh ? (L.issuance || null) : state.postIssuance);
      // 최신 표는 이름·열 수가 달라 폭이 다르다 (1~2M 이 1M·2M 로 갈리기도 한다)
      fitTables(root);
    });
  }
}

/* 발행내역 상세는 글 본문보다 늦게 도착한다. 그 전에 떠 둔 원본에는 건수
 * 버튼이 없어서, 최신으로 갔다가 '해당 주차' 로 돌아오면 목록이 안 펼쳐졌다.
 * 버튼이 붙은 뒤의 모습으로 원본을 다시 뜬다. */
function refreshSwapOriginals(root) {
  root.querySelectorAll('.table-wrap').forEach((wrap) => {
    if (wrap._weekHtml !== undefined && !wrap.classList.contains('is-fresh')) {
      wrap._weekHtml = wrap.innerHTML;
    }
  });
}

function shortDate(iso) {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${Number(m[2])}/${Number(m[3])}` : iso;
}

/* 이 기준일의 표를 눌러 본 적이 있는지. '봤다'를 참·거짓으로 두면 첫 클릭
 * 뒤로 새 자료가 와도 영영 안 돈다. 본 날짜를 적어 두고 그날 것만 재운다.
 *
 * 사생활 보호 모드나 저장을 막아 둔 브라우저는 읽기·쓰기 둘 다에서 예외를
 * 던지므로 감싸 둔다. 실패하면 그냥 매번 돌린다 - 안 도는 것보다 낫다. */
const SWAP_SEEN_KEY = 'bw.swapSeen';
function swapSeen(asOf) {
  if (!asOf) return false;
  try { return localStorage.getItem(SWAP_SEEN_KEY) === asOf; } catch (e) { return false; }
}
function markSwapSeen(asOf) {
  if (!asOf) return;
  try { localStorage.setItem(SWAP_SEEN_KEY, asOf); } catch (e) { /* 저장 못 해도 그만 */ }
}

async function renderPost(slug) {
  const meta = state.index.find((p) => p.slug === slug);
  if (!meta) { location.hash = '#/'; return; }

  // 글을 열 때는 가로 데크에서 빠져나온다. 글 안에서까지 옆으로 넘어가면
  // 읽다가 손이 스치기만 해도 딴 화면으로 튄다.
  els.view.classList.remove('deck-mode');

  els.backBtn.hidden = false;
  document.title = `${meta.title} · ${SITE_NAME}`;
  els.view.innerHTML = '<div class="empty"><p>불러오는 중…</p></div>';

  let md = state.cache.get(slug);
  if (md === undefined) {
    try {
      const env = await fetchJson(`${POSTS_DIR}/${meta.file}`);
      md = await openEnvelope(state.keys, env);
      state.cache.set(slug, md);
    } catch (err) {
      els.view.innerHTML = `<div class="empty"><p>글을 불러오지 못했습니다.</p><code>${escapeHtml(err.message)}</code></div>`;
      return;
    }
  }

  els.view.innerHTML = `
    <article>
      <header class="post-head">
        <div class="card-meta">
          <span class="chip">${escapeHtml(meta.week || '')}</span>
          <span>${formatDate(meta.date)}</span>
          <span class="readtime">
            <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M12 7.2v5l3.2 2" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>${readingMinutes(md)}분 읽기</span>
        </div>
        <h1>${escapeHtml(meta.title)}</h1>
        <p class="byline">
          <b>${escapeHtml(AUTHOR.name)} ${escapeHtml(AUTHOR.title)}</b>
          <span>${escapeHtml(AUTHOR.org)} ${escapeHtml(AUTHOR.team)}</span>
        </p>
      </header>
      ${renderDigest(meta.digest)}
      <div class="prose">${renderMarkdown(md)}</div>
      ${renderEvents(meta.events)}
      <footer class="signoff">
        <span class="signoff-mark" aria-hidden="true">채</span>
        <div>
          <b>${escapeHtml(AUTHOR.name)} ${escapeHtml(AUTHOR.title)}</b>
          <span>${escapeHtml(AUTHOR.org)} ${escapeHtml(AUTHOR.team)} · ${escapeHtml(AUTHOR.cert)}</span>
          ${AUTHOR.email ? `<a class="signoff-mail" href="mailto:${escapeHtml(AUTHOR.email)}">${escapeHtml(AUTHOR.email)}</a>` : ''}
          <span class="signoff-tel">${escapeHtml(AUTHOR.tel)}</span>
        </div>
      </footer>
    </article>`;
  els.view.focus();
  window.scrollTo(0, 0);
  setProgress(true);
  mountCharts(els.view, meta.date);
  mountEventArticles(els.view, meta.week);

  mountLatestSwap(els.view, meta);
  // 표 전환 스위치까지 붙은 뒤에 건다 - 스위치도 같이 떠오르도록
  mountMotion(els.view);
  fitTables(els.view);
  // 웹폰트가 늦게 오면 글자 폭이 바뀐다. 그때 한 번 더 잰다.
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => fitTables(els.view));

  // 발행내역 상세는 이 글을 열 때만 따로 받아온다. 목록에 함께 실으면
  // 잠금해제 한 번에 글 수만큼의 상세가 통째로 딸려온다.
  if (meta.issFile) {
    let iss = state.issCache.get(slug);
    if (iss === undefined) {
      try {
        const env = await fetchJson(`${POSTS_DIR}/${meta.issFile}`);
        iss = JSON.parse(await openEnvelope(state.keys, env));
        state.issCache.set(slug, iss);
      } catch (err) {
        iss = null;
      }
    }
    // 사용자가 그 사이 다른 글로 넘어갔으면 붙이지 않는다.
    if (iss && location.hash === `#/p/${slug}`) {
      // 표를 최신으로 바꿔 끼울 때 다시 달아야 하므로 들고 있는다.
      state.postIssuance = iss;
      mountSpcToggles(els.view, iss);
      // 이 상세는 글보다 늦게 도착한다. 그 전에 저장해 둔 원본에는 건수
      // 버튼이 없어서, 최신으로 갔다가 돌아오면 목록이 안 펼쳐졌다.
      refreshSwapOriginals(els.view);
    }
  }
}

function route() {
  const hash = location.hash || '#/';
  const post = hash.match(/^#\/p\/(.+)$/);
  if (post) { renderPost(decodeURIComponent(post[1])); return; }
  // #/x/radar/<기사 id> : 메일에서 기사 제목을 누르면 그 기사가 펼쳐진 채로 열린다.
  // 비밀번호를 아직 안 넣은 사람은 잠금 화면을 거친 뒤 unlock() -> route() 로 같은 주소에 온다.
  const page = hash.match(/^#\/x\/([^/]+)(?:\/(.+))?$/);
  if (page) { renderPage(decodeURIComponent(page[1]), page[2] ? decodeURIComponent(page[2]) : ''); return; }
  renderList();
}

/* ================= 구독 안내 카드 (잠금 화면) ================= */

/* 옆으로 넘기는 카드 세 장. 지금 몇 번째인지 점으로 알린다. */
(function mountPromo() {
  const track = document.getElementById('promo-track');
  const dots = document.querySelectorAll('#promo-dots i');
  if (!track || !dots.length) return;
  let t = null;
  track.addEventListener('scroll', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      // 이미지마다 <a>(display: contents)로 감싸 두었다. 상자가 있는 건 img 뿐이다.
      const cards = track.querySelectorAll('img');
      const mid = track.scrollLeft + track.clientWidth / 2;
      let idx = 0;
      for (let i = 0; i < cards.length; i++) {
        if (cards[i].offsetLeft <= mid) idx = i;
      }
      dots.forEach((d, i) => d.classList.toggle('on', i === idx));
    }, 50);
  }, { passive: true });

  // 카드를 누르면 그 카드부터 전체 화면으로 넘겨 본다. 예전에는 카드마다 새 창으로
  // 따로 열려서 하나 보고 돌아와 다음 것을 또 눌러야 했다.
  const links = [...track.querySelectorAll('a')];
  links.forEach((a, i) => a.addEventListener('click', (e) => { e.preventDefault(); openPromoViewer(i); }));
})();

/* 카톡 안의 브라우저로 열렸을 때 안내.
 *   카톡 브라우저에서는 '홈 화면에 추가' 가 없고, 여기서 저장한 비밀번호는 사파리·
 *   크롬·홈 화면 아이콘과 따로 논다. 단톡방으로 링크를 돌리면 대부분 여기로 들어온다.
 *   카톡이 받아 주는 openExternal 주소로 기본 브라우저를 연다. 안 되는 기기도 있어
 *   메뉴 위치를 같이 적는다. 이미 비밀번호를 저장해 바로 열리는 사람은 잠금 화면을
 *   안 거치므로 이 안내도 보지 않는다. */
(function mountInApp() {
  const box = document.getElementById('inapp');
  if (!box || !/KAKAOTALK/i.test(navigator.userAgent)) return;
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  box.hidden = false;
  const btn = document.getElementById('inapp-open');
  btn.textContent = ios ? 'Safari로 열기' : '크롬 등 기본 브라우저로 열기';
  const menu = document.getElementById('inapp-menu');
  if (menu) menu.textContent = ios ? "'Safari로 열기'" : "'다른 브라우저로 열기'";
  btn.addEventListener('click', () => {
    const url = location.href.split('#')[0];
    location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(url);
  });
})();

/* 홈 화면에 앱으로 추가 (잠금 화면 단추 · 로그인 뒤 한 줄 권유 · 오른쪽 위 단추).
 *   갤럭시 크롬·삼성 인터넷: 브라우저가 주는 설치 창(beforeinstallprompt)을 바로 띄운다.
 *   아이폰: 애플이 웹에서 자동 추가를 막아 두었다 - 공유 단추를 가리키는 안내를 겹쳐 띄운다.
 *   카톡 안: 홈 화면 추가가 안 되므로 기본 브라우저로 넘기면서 ?a2hs=1 을 붙여,
 *   넘어간 쪽에서 설치 창이나 안내가 이어서 뜨게 한다.
 *   이미 앱(홈 화면 아이콘)으로 열었으면 아무것도 보이지 않는다. */
(function mountA2HS() {
  const ua = navigator.userAgent;
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (standalone()) return;
  const ios = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(ua);
  const kakao = /KAKAOTALK/i.test(ua);
  const samsung = /SamsungBrowser/i.test(ua);
  const iosOther = ios && /CriOS|FxiOS|EdgiOS|NAVER|Whale/i.test(ua);
  const lockBtn = document.getElementById('a2hs-lock');
  const hdrBtn = document.getElementById('a2hs-btn');
  const bar = document.getElementById('a2hs-bar');
  let deferred = null;
  let barOff = false;
  try { barOff = localStorage.getItem('a2hs-bar-off') === '1'; } catch (_) { /* 저장 불가 */ }

  function show(on) {
    if (lockBtn) lockBtn.hidden = !on;
    if (hdrBtn) hdrBtn.hidden = !on;
    if (bar) bar.hidden = !on || barOff;
  }
  // 휴대폰이면 처음부터 보인다. PC 는 브라우저가 설치를 지원할 때(설치 창 이벤트가 오면)만.
  show(ios || android);

  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; show(true); });
  window.addEventListener('appinstalled', () => { deferred = null; show(false); closeGuide(); toast('홈 화면에 추가했습니다'); });

  async function install() {
    if (!deferred) return false;
    const ev = deferred;
    deferred = null;
    ev.prompt();
    try { const r = await ev.userChoice; if (r && r.outcome === 'accepted') show(false); } catch (_) { /* 무시 */ }
    return true;
  }

  async function run() {
    if (kakao) {
      const base = location.href.split('#')[0].replace(/[?&]a2hs=1/, '');
      const url = base + (base.includes('?') ? '&' : '?') + 'a2hs=1';
      location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(url);
      return;
    }
    if (await install()) return;
    openGuide(false);
  }

  const shareIco = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 3v12M7.5 7.5L12 3l4.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 10H6.5A1.5 1.5 0 005 11.5v8A1.5 1.5 0 006.5 21h11a1.5 1.5 0 001.5-1.5v-8a1.5 1.5 0 00-1.5-1.5H16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  let sheet = null;
  function closeGuide() { if (sheet) { sheet.remove(); sheet = null; } }
  // canInstall: 카톡에서 넘어온 갤럭시처럼 설치 창은 준비됐는데 손가락 한 번이 필요한 경우
  function openGuide(canInstall) {
    closeGuide();
    let steps;
    let where = 'bottom';
    if (canInstall) {
      steps = null;
    } else if (ios && !iosOther) {
      steps = [`화면 아래 <b>공유</b> 버튼 <i class="a2g-ico">${shareIco}</i> 을 누르세요<small>안 보이면 오른쪽 아래 <b>⋯</b> 를 누른 뒤 공유</small>`,
               '목록을 아래로 내려 <b>홈 화면에 추가</b>',
               '오른쪽 위 <b>추가</b>를 누르면 끝'];
    } else if (ios) {
      where = 'top';
      steps = [`주소창 오른쪽 <b>공유</b> 버튼 <i class="a2g-ico">${shareIco}</i> 을 누르세요`,
               '<b>홈 화면에 추가</b>를 누르세요<small>목록에 없으면 Safari로 열어 주세요</small>',
               '<b>추가</b>를 누르면 끝'];
    } else if (samsung) {
      steps = ['화면 아래 <b>메뉴(≡)</b>를 누르세요', '<b>현재 페이지 추가</b> → <b>홈 화면</b>', '<b>추가</b>를 누르면 끝'];
    } else {
      where = 'top';
      steps = ['오른쪽 위 <b>메뉴(⋮)</b>를 누르세요', '<b>홈 화면에 추가</b> 또는 <b>앱 설치</b>', '<b>설치</b>(또는 추가)를 누르면 끝'];
    }
    sheet = document.createElement('div');
    sheet.className = `a2g a2g-${where}`;
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', '홈 화면에 앱으로 추가');
    sheet.innerHTML = `
      <div class="a2g-card">
        <button type="button" class="a2g-x" aria-label="닫기">✕</button>
        <img src="icons/icon-192.png?v=20261104c" width="56" height="56" alt="">
        <h3>홈 화면에 앱으로 추가</h3>
        <p class="a2g-sub">아이콘 하나로 매일 바로 열립니다</p>
        ${steps
          ? `<ol>${steps.map((s, i) => `<li><span>${i + 1}</span><div>${s}</div></li>`).join('')}</ol>
             <p class="a2g-tip">비밀번호를 넣을 때 <b>'이 기기에서 기억'</b>을 체크하면 다음부터 바로 열립니다.</p>`
          : '<button type="button" class="a2g-install">설치하기</button>'}
      </div>
      ${steps ? `<div class="a2g-arrow" aria-hidden="true">${where === 'top' ? '↑' : '↓'}</div>` : ''}`;
    document.body.appendChild(sheet);
    sheet.addEventListener('click', async (e) => {
      if (e.target === sheet || e.target.closest('.a2g-x')) { closeGuide(); return; }
      if (e.target.closest('.a2g-install')) { closeGuide(); if (!(await install())) openGuide(false); }
    });
  }

  [lockBtn, hdrBtn, document.getElementById('a2hs-go')].forEach((b) => b && b.addEventListener('click', run));
  const x = document.getElementById('a2hs-x');
  if (x) x.addEventListener('click', () => {
    barOff = true;
    try { localStorage.setItem('a2hs-bar-off', '1'); } catch (_) { /* 무시 */ }
    if (bar) bar.hidden = true;
  });

  // 카톡에서 '앱으로 추가'를 눌러 넘어온 경우: 주소의 표시를 지우고 이어서 진행한다.
  if (/[?&]a2hs=1/.test(location.search)) {
    history.replaceState(null, '', location.pathname + location.search.replace(/[?&]a2hs=1/, '').replace(/^&/, '?') + location.hash);
    setTimeout(() => openGuide(!!deferred), 900);
  }
})();
/* 구독 안내 카드 전체 화면 보기.
 *   이미지를 누르거나 옆으로 밀면 다음 장, 왼쪽 3분의 1 을 누르면 이전 장.
 *   위에 '1 / 3', 아래에 '구독 신청하기'. ✕·Esc·휴대폰 뒤로가기로 닫는다.
 *   뒤로가기는 history 에 한 칸을 넣어 받는다 - 안 그러면 사이트를 빠져나간다. */
let promoViewer = null;
function openPromoViewer(start) {
  const srcs = [...document.querySelectorAll('#promo-track img')].map((img) => ({ src: img.currentSrc || img.src, alt: img.alt }));
  if (!srcs.length) return;
  if (!promoViewer) {
    const v = document.createElement('div');
    v.className = 'pv';
    v.setAttribute('role', 'dialog');
    v.setAttribute('aria-modal', 'true');
    v.setAttribute('aria-label', `${SITE_NAME} 안내 카드`);
    v.innerHTML = `
      <div class="pv-top"><span class="pv-count"></span>
        <button type="button" class="pv-close" aria-label="닫기">✕</button></div>
      <div class="pv-track">${srcs.map((s) => `<div class="pv-slide"><img src="${escapeHtml(s.src)}" alt="${escapeHtml(s.alt)}"></div>`).join('')}</div>
      <div class="pv-bottom">
        <div class="pv-dots">${srcs.map(() => '<i></i>').join('')}</div>
        <button type="button" class="pv-cta">구독 신청하기</button>
      </div>`;
    document.body.appendChild(v);
    const track = v.querySelector('.pv-track');
    const count = v.querySelector('.pv-count');
    const dots = [...v.querySelectorAll('.pv-dots i')];
    const n = srcs.length;
    const cur = () => Math.round(track.scrollLeft / (track.clientWidth || 1));
    const mark = () => {
      const i = Math.max(0, Math.min(n - 1, cur()));
      count.textContent = `${i + 1} / ${n}`;
      dots.forEach((d, k) => d.classList.toggle('on', k === i));
    };
    const go = (i) => track.scrollTo({ left: Math.max(0, Math.min(n - 1, i)) * track.clientWidth, behavior: 'smooth' });
    track.addEventListener('scroll', () => requestAnimationFrame(mark), { passive: true });
    track.addEventListener('click', (e) => {
      const r = track.getBoundingClientRect();
      if (e.clientX - r.left < r.width / 3) go(cur() - 1); else go(cur() + 1);
    });
    v.querySelector('.pv-close').addEventListener('click', () => closePromoViewer());
    v.querySelector('.pv-cta').addEventListener('click', () => {
      closePromoViewer();
      const cta = document.getElementById('promo-cta');
      if (cta && !cta.hidden) cta.click();
    });
    document.addEventListener('keydown', (e) => {
      if (v.hidden) return;
      if (e.key === 'Escape') closePromoViewer();
      else if (e.key === 'ArrowRight') go(cur() + 1);
      else if (e.key === 'ArrowLeft') go(cur() - 1);
    });
    window.addEventListener('popstate', () => { if (!v.hidden) closePromoViewer(true); });
    promoViewer = { v, track, mark };
  }
  const { v, track, mark } = promoViewer;
  v.hidden = false;
  document.documentElement.classList.add('pv-open');
  history.pushState({ promoViewer: true }, '');
  // 열자마자 누른 카드 자리로 (애니메이션 없이)
  requestAnimationFrame(() => { track.scrollLeft = start * track.clientWidth; mark(); });
}

function closePromoViewer(fromPop) {
  if (!promoViewer || promoViewer.v.hidden) return;
  promoViewer.v.hidden = true;
  document.documentElement.classList.remove('pv-open');
  // ✕ 로 닫았으면 열 때 넣은 history 한 칸을 걷어낸다
  if (!fromPop && history.state && history.state.promoViewer) history.back();
}

/* ================= 움직임 (2026-10 개편) ================= */

/* 화면에 들어오는 것을 차례로 띄운다. 모양은 styles.css 의 .reveal / .in.
 *   목록: 배너 칸(숫자 올려 세기 + 추이선 그리기), 발행글 머리, 글 카드
 *   글:   머리, 요약, 본문 문단·표·차트, 서명
 * 다시 그릴 때마다 옛 관찰자를 끊는다. 안 끊으면 사라진 요소를 계속 붙들고 있다.
 * 휴대폰 '동작 줄이기·애니메이션 제거' 설정과 상관없이 모두 돈다 (사용자 결정
 * 2026-10-21 - 그 설정을 따르는 것은 CSS 의 배너 끝점 깜빡임 하나뿐).
 * 관찰자가 없는 옛 브라우저만 처음부터 다 보여 준다. */
let motionIO = null;
let calmNext = false;

function mountMotion(root, calm) {
  if (motionIO) { motionIO.disconnect(); motionIO = null; }
  root.classList.toggle('calm', !!calm);

  const isPost = !!root.querySelector(':scope > article');
  const sel = isPost
    ? 'article .post-head, article .digest, article .prose > *, article .signoff'
    : '.bn-item, .list-head, .card, .more, .slide:not([data-slug="posts"]) .pcard, .pc-foot, .rd-art, .rd-sec > h2, .rd-table';
  const targets = [...root.querySelectorAll(sel)];
  // 같은 화면을 다시 그린 것이면 움직임 없이 그대로 둔다
  if (calm) return;

  let n = 0;
  targets.forEach((el) => {
    el.classList.add('reveal');
    // 나란히 놓인 배너 네 칸은 조금씩 늦게
    if (el.classList.contains('bn-item')) el.style.transitionDelay = `${(n++ % 4) * 90}ms`;
  });

  if (!('IntersectionObserver' in window)) {
    targets.forEach((el) => el.classList.add('in'));
    return;
  }

  motionIO = new IntersectionObserver((entries) => {
    let k = 0;
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      const el = e.target;
      // 한꺼번에 들어온 카드는 순서대로 조금씩 늦춘다. 다 뜨면 지연을 지워
      // 손을 올렸을 때 반응이 굼뜨지 않게 한다.
      if (!isPost && !el.classList.contains('bn-item')) {
        el.style.transitionDelay = `${k++ * 80}ms`;
        setTimeout(() => { el.style.transitionDelay = ''; }, 1200);
      }
      el.classList.add('in');
      if (el.classList.contains('bn-item')) {
        const v = el.querySelector('.bn-value');
        if (v) countUp(v);
      }
      motionIO.unobserve(el);
    });
  }, { threshold: isPost ? 0.08 : 0.15, rootMargin: '0px 0px -5% 0px' });
  targets.forEach((el) => motionIO.observe(el));
}

/* 기관·시공사 이름을 한 줄로 두었더니(styles.css) 그날 이름에 따라 표가 넘칠 수
 * 있다. 칸 여백은 폭마다 재서 맞춰 두었지만 이름은 매일 바뀐다. 그래서 그려진
 * 뒤에 재 보고, 넘치는 표만 단계적으로 물러선다.
 *   fit1: 이름 칸 글자를 조금 줄이고 자간을 조인다
 *   fit2: 그래도 넘치면 그 표만 예전처럼 이름 줄바꿈을 허용한다 */
function fitTables(root) {
  root.querySelectorAll('.table-wrap[data-cols="7"], .table-wrap[data-cols="8"]').forEach((w) => {
    w.classList.remove('fit1', 'fit2');
    if (w.scrollWidth - w.clientWidth <= 0) return;
    w.classList.add('fit1');
    if (w.scrollWidth - w.clientWidth > 0) w.classList.add('fit2');
  });
}
let fitTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(fitTimer);
  fitTimer = setTimeout(() => fitTables(els.view), 150);
});

/* 휴대폰에서 홈 화면 앱을 다시 열거나 브라우저로 돌아오면 페이지를 새로 그리지
 * 않고 하던 화면을 그대로 이어 보여 준다. 그래서 배너 움직임이 처음 연 순간
 * 한 번뿐이었다 - 저장된 비밀번호로 바로 열리면 그 한 번도 스플래시 뒤에서
 * 지나간다. 1분 넘게 떠나 있다가 돌아오면 배너를 처음부터 다시 돌린다.
 * 잠깐 다른 앱을 보고 온 것까지 매번 다시 돌리면 오히려 거슬린다. */
const REPLAY_AFTER_MS = 60000;
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
  if (hiddenAt && Date.now() - hiddenAt > REPLAY_AFTER_MS) replayBanner();
});
// 뒤로가기 캐시에서 되살아난 페이지도 그리지 않고 그대로 나온다
window.addEventListener('pageshow', (e) => { if (e.persisted) replayBanner(); });

function replayBanner() {
  if (!motionIO) return;
  const items = [...els.view.querySelectorAll('.bn-item.reveal')];
  if (!items.length) return;
  // 숨긴 상태로 '순간이동' 시킨 뒤 다시 관찰한다. 전환을 끈 채 되돌리지 않으면
  // 사라지는 쪽으로 0.9초를 거꾸로 돌다가 다시 떠서 어수선하다.
  items.forEach((el) => { el.classList.add('bn-reset'); el.classList.remove('in'); });
  void els.view.offsetWidth;
  items.forEach((el) => { el.classList.remove('bn-reset'); motionIO.observe(el); });
}

/* 배너 숫자를 0 에서 올려 센다. 끝나면 원래 글자를 그대로 돌려놓는다 -
 * 반올림으로 마지막 자리가 어긋나 보이는 일이 없게. */
function countUp(el) {
  const node = el.firstChild;                  // "2.79" (뒤에 <em>%</em>)
  if (!node || node.nodeType !== 3) return;
  // 원래 글자는 처음 한 번만 떠 둔다. 세는 도중에 다시 돌리면(앱으로 돌아옴)
  // 그때의 중간값을 목표로 삼아 2.72 같은 엉뚱한 숫자에서 멈췄다.
  if (el.dataset.v === undefined) el.dataset.v = node.nodeValue;
  const text = el.dataset.v;
  const target = parseFloat(text.replace(/,/g, ''));
  if (!isFinite(target)) return;
  const digits = (text.split('.')[1] || '').length;
  // 앞서 돌던 세기는 멈춘다 - 둘이 번갈아 글자를 쓰면 숫자가 튄다
  const token = (el._countToken = (el._countToken || 0) + 1);
  const start = performance.now();
  const dur = 1300;
  const tick = (now) => {
    if (el._countToken !== token) return;
    // 프레임 시각이 시작 시각보다 살짝 앞설 수 있다. 그대로 두면 첫 장에 '-0.06' 이 찍혔다.
    const t = Math.min(1, Math.max(0, (now - start) / dur));
    const eased = 1 - Math.pow(1 - t, 4);
    node.nodeValue = t < 1 ? (target * eased).toFixed(digits) : text;
    if (t < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/* 최신 글 NEW 표시. 글 날짜는 예고하는 주의 월요일이라 일요일 발행 직후엔
 * 하루 미래다. 그 주가 지나면(7일) 뗀다. */
function isFresh(iso) {
  const d = new Date(`${iso}T00:00:00`);
  return !isNaN(d) && Date.now() - d.getTime() < 7 * 86400000;
}

/* 스크롤하면 표지가 살짝 작아지며 물러난다. 리스너는 한 번만 걸고,
 * 그때그때 화면에 있는 표지들에만 적용한다 (목록은 화면마다 표지가 있다).
 * 목록은 창이 아니라 화면(.slide)마다 세로로 스크롤한다. 그래서 창의 scroll
 * 만 들으면 안 움직였다 - 캡처 단계로 안쪽 스크롤까지 받고, 표지가 든 화면의
 * scrollTop 을 쓴다. */
let heroTick = false;
document.addEventListener('scroll', () => {
  if (heroTick) return;
  heroTick = true;
  requestAnimationFrame(() => {
    heroTick = false;
    const heroes = els.view.querySelectorAll('.hero');
    if (!heroes.length) return;
    heroes.forEach((h) => {
      const sc = h.closest('.slide');
      const y = sc && sc.scrollHeight > sc.clientHeight ? sc.scrollTop : (window.scrollY || 0);
      const p = Math.min(1, Math.max(0, y / (h.offsetHeight || 1)));
      h.style.transform = p ? `scale(${(1 - p * 0.05).toFixed(4)})` : '';
      h.style.opacity = p ? String(+(1 - p * 0.35).toFixed(3)) : '';
    });
  });
}, { passive: true, capture: true });
/* ================= 읽기 시간 ================= */

/* 표·수식은 눈으로 훑고 넘어가므로 글자 수에서 뺀다.
   한글 본문은 분당 500자 남짓 읽는다. 이 글은 숫자가 많아 조금 더 걸리지만,
   짧게 잡아 실제보다 오래 걸리는 것보다 넉넉히 잡는 편이 덜 배신당한다. */
function readingMinutes(md) {
  const text = md
    .replace(/^\|.*$/gm, '')          // 표
    .replace(/^\s*<!--[\s\S]*?-->/g, '')
    .replace(/[#>*_`[\]()]/g, '');
  const chars = text.replace(/\s+/g, '').length;
  return Math.max(1, Math.round(chars / 500));
}

/* ================= 읽기 진행바 ================= */

/* scroll 이벤트마다 레이아웃을 읽으면 스크롤이 끊긴다.
   rAF 로 한 프레임에 한 번만 계산한다. */
const progress = { on: false, ticking: false };

function onScrollFrame() {
  progress.ticking = false;
  if (!progress.on) return;
  const y = window.scrollY || document.documentElement.scrollTop || 0;
  const h = document.documentElement.scrollHeight - window.innerHeight;
  const r = h > 40 ? Math.min(1, Math.max(0, y / h)) : 0;
  els.progress.firstElementChild.style.transform = `scaleX(${r})`;
}

function onScroll() {
  if (progress.ticking) return;
  progress.ticking = true;
  requestAnimationFrame(onScrollFrame);
}

// 글과 목록을 오갈 때 처음 상태로 되돌린다.
function setProgress(isPost) {
  progress.on = isPost;
  els.progress.classList.toggle('on', isPost);
  els.progress.firstElementChild.style.transform = 'scaleX(0)';
}

/* ================= 테마 ================= */

function applyTheme(theme) {
  if (theme) document.documentElement.setAttribute('data-theme', theme);
  else document.documentElement.removeAttribute('data-theme');
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme');
  const sysDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const next = cur ? (cur === 'dark' ? 'light' : 'dark') : (sysDark ? 'light' : 'dark');
  applyTheme(next);
  localStorage.setItem(THEME_KEY, next);
}

/* ================= 잠금 해제 ================= */

function showLock(message) {
  els.app.hidden = true;
  els.lock.hidden = false;
  showSignup(false);
  els.lockError.hidden = !message;
  els.lockError.textContent = message || '';
  els.unlockBtn.disabled = false;
  els.unlockBtn.textContent = '열기';
  els.pw.value = '';
  els.pw.focus();
}

/* ================= 구독 신청 ================= */

// 잠금화면 안에서 세 장(비밀번호 / 신청서 / 접수완료) 중 하나만 보인다.
function showSignup(on, done) {
  if (!els.signupForm) return;
  els.lockForm.hidden = !!on || !!done;
  els.signupForm.hidden = !on;
  els.signupDone.hidden = !done;
  // 구독 안내 카드는 비밀번호 화면에서만. 신청서를 열면 신청서가 맨 위로 오게 감춘다.
  if (els.promo) els.promo.hidden = !!on || !!done;
  if (!on) {
    els.signupError.hidden = true;
    els.signupBtn.disabled = false;
    els.signupBtn.textContent = '신청하기';
  }
}

async function submitSignup() {
  const val = (id) => (document.getElementById(id).value || '').trim();
  const body = {
    name: val('su-name'),
    org: val('su-org'),
    segment: val('su-segment'),
    role: val('su-role'),
    email: val('su-email'),
    phone: val('su-phone'),
    note: val('su-note'),
    hp: val('su-hp'),
  };

  // Content-Type 을 text/plain 으로 둔다. application/json 으로 보내면
  // 브라우저가 사전 요청(preflight)을 먼저 보내는데 Apps Script 는 그걸
  // 처리하지 못해 요청이 통째로 막힌다. 받는 쪽에서 JSON 으로 파싱한다.
  let res;
  try {
    res = await fetch(SIGNUP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
      redirect: 'follow',
    });
  } catch {
    // 네트워크 오류는 'Failed to fetch' 로 온다. 그대로 보여줄 말이 아니다.
    throw new Error('접수처에 연결하지 못했습니다. 잠시 후 다시 시도해주세요.');
  }
  if (!res.ok) throw new Error(`접수처가 응답하지 않았습니다 (${res.status}).`);

  let out;
  try {
    out = await res.json();
  } catch {
    throw new Error('접수처의 응답을 읽지 못했습니다. 잠시 후 다시 시도해주세요.');
  }
  if (!out.ok) throw new Error(out.error || '접수하지 못했습니다.');
}

// 축소판일 때는 같은 이름의 .lite 파일을 받는다. 파일이 아예 다르므로
// 표가 든 원본은 내려받아도 열 수 없다.
function encPath(name) {
  return state.lite ? name.replace(/\.enc\.json$/, '.lite.enc.json') : name;
}

/* 비밀번호 -> 콘텐츠 키.
 *
 * 비밀번호는 'k3f-x7m2qp9w' 꼴이고 앞 세 글자가 꾸러미 번호다. 그 번호로
 * keys.json 에서 자기 꾸러미만 찾아 풀고, 안에 든 콘텐츠 키를 꺼낸다.
 * 번호가 없으면 모든 꾸러미를 하나씩 풀어봐야 하는데, PBKDF2 20만 회를
 * 사람 수만큼 돌리면 20명만 돼도 로그인이 8초씩 걸린다.
 *
 * 번호는 공개돼도 된다. 그것만으로는 아무것도 열리지 않는다.
 */
async function unwrapKeys(password) {
  const store = await fetchJson(`${POSTS_DIR}/keys.json`, false);
  const id = String(password).split('-')[0];
  const entry = store.entries && store.entries[id];
  // 번호가 없는 것과 비밀번호가 틀린 것을 굳이 구분해 알리지 않는다.
  if (!entry) throw new Error('AUTH_FAILED');

  const wrap = await deriveKeys(password, entry.salt, store.iterations);
  let payload;
  try {
    payload = JSON.parse(await openEnvelope(wrap, entry));
  } catch {
    throw new Error('AUTH_FAILED');
  }

  const raw = new Uint8Array([...b64ToBytes(payload.aes), ...b64ToBytes(payload.mac)]);
  return {
    keys: {
      aes: await crypto.subtle.importKey('raw', raw.slice(0, 32), { name: 'AES-CBC' }, false, ['decrypt']),
      mac: await crypto.subtle.importKey('raw', raw.slice(32, 64), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']),
    },
    lite: entry.tier === 'lite',
  };
}

async function unlock(password, persist) {
  const { keys, lite } = await unwrapKeys(password);

  state.keys = keys;
  state.lite = lite;

  // 작성자 정보도 암호문으로 받아온다. 실패해도 글은 읽을 수 있어야 하므로 막지 않는다.
  try {
    const authorEnv = await fetchJson(`${POSTS_DIR}/${encPath('author.enc.json')}`);
    AUTHOR = Object.assign(AUTHOR, JSON.parse(await openEnvelope(keys, authorEnv)));
    renderFoot();
  } catch { /* 서명란이 비는 정도로 그친다 */ }

  const indexJson = await fetchJson(`${POSTS_DIR}/${encPath('index.enc.json')}`);
  const parsed = JSON.parse(await openEnvelope(keys, indexJson));
  state.index = (Array.isArray(parsed) ? parsed.flat() : [parsed]).filter(Boolean);
  state.index.sort((a, b) => (a.date < b.date ? 1 : -1));

  // 상시 지표와 탭. 아직 안 구웠으면 없는 대로 둔다 - 글은 읽을 수 있어야 한다.
  //
  // 실패를 조용히 삼키지 않는다. 한 번 그렇게 뒀다가 경로에서 posts/ 가
  // 빠진 것을 못 보고, 배너가 안 뜨는 이유를 캐시 탓으로 한참 헤맸다.
  try {
    const extra = JSON.parse(await openEnvelope(keys,
      await fetchJson(`${POSTS_DIR}/${encPath('pages.enc.json')}`)));
    state.banner = extra.banner || [];
    state.policy = extra.policy || [];
    state.pages = extra.pages || [];
    state.updated = extra.updated || '';
    state.updatedAt = extra.updatedAt || '';
    state.latest = extra.latest || null;
    // full 묶음에만 들어 있다. lite 는 이 칸이 없어 탭도 안 생긴다.
    state.radar = extra.radar || null;
    // 카카오 지도 JavaScript 키. 암호화된 묶음 안에만 있다 (publish-pages.ps1).
    state.mapKey = extra.mapKey || '';
    // PF 전단채 시장 (pf-market-lib.ps1). lite 는 firms 가 빈 채로 온다.
    state.pfMarket = extra.pfMarket || null;
  } catch (err) {
    console.warn('상시 지표를 불러오지 못했습니다:', err);
    state.banner = [];
    state.policy = [];
    state.pages = [];
    state.updated = '';
    state.updatedAt = '';
    state.latest = null;
    state.radar = null;
    state.mapKey = '';
    state.pfMarket = null;
  }

  (persist ? localStorage : sessionStorage).setItem(STORAGE_KEY, password);

  els.lock.hidden = true;
  els.app.hidden = false;
  route();
}

function lockUp() {
  sessionStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(STORAGE_KEY);
  state.keys = null;
  state.index = [];
  state.cache.clear();
  state.issCache.clear();
  // 잠그면 화면에 남은 개인정보도 함께 지운다.
  AUTHOR = { name: '', title: '', org: '', team: '', cert: '', tel: '', email: '' };
  renderFoot();
  location.hash = '#/';
  showLock('');
}

/* ================= 시작 ================= */

async function boot() {
  applyTheme(localStorage.getItem(THEME_KEY));

  if (!window.crypto || !crypto.subtle) {
    document.body.innerHTML =
      '<div class="empty" style="padding:80px 24px">' +
      '<p><strong>보안 컨텍스트가 아닙니다.</strong></p>' +
      '<p>파일을 직접 여는 대신 로컬 서버로 접속하세요.</p>' +
      '<code>.\\scripts\\serve.ps1</code></div>';
    return;
  }

  try {
    state.manifest = await fetchJson(`${POSTS_DIR}/manifest.json`, false);
  } catch {
    document.body.innerHTML =
      '<div class="empty" style="padding:80px 24px">' +
      '<p><strong>아직 설정되지 않았습니다.</strong></p>' +
      '<p>첫 글을 발행하면 비밀번호와 저장소가 만들어집니다.</p>' +
      '<code>.\\scripts\\publish.ps1 -Path drafts\\draft-....md</code></div>';
    return;
  }

  const saved = sessionStorage.getItem(STORAGE_KEY) || localStorage.getItem(STORAGE_KEY);
  if (saved) {
    try { await unlock(saved, !!localStorage.getItem(STORAGE_KEY)); return; }
    catch { sessionStorage.removeItem(STORAGE_KEY); localStorage.removeItem(STORAGE_KEY); }
  }
  showLock('');
}

els.lockForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = els.pw.value;
  if (!pw) return;
  els.unlockBtn.disabled = true;
  els.unlockBtn.textContent = '확인 중…';
  try {
    await unlock(pw, els.remember.checked);
  } catch (err) {
    showLock(err.message === 'AUTH_FAILED' ? '비밀번호가 맞지 않습니다.' : `열지 못했습니다: ${err.message}`);
  }
});

// 접수처가 아직 연결되지 않았으면 신청 버튼을 아예 감춘다.
// 눌렀는데 아무 일도 안 일어나는 것보다 없는 편이 낫다.
if (!SIGNUP_URL) {
  if (els.signupOpen) els.signupOpen.closest('.lock-alt').hidden = true;
  if (els.promoCta) els.promoCta.hidden = true;
} else {
  const openSignup = () => {
    showSignup(true);
    window.scrollTo(0, 0);
    document.getElementById('su-name').focus();
  };
  els.signupOpen.addEventListener('click', openSignup);
  if (els.promoCta) els.promoCta.addEventListener('click', openSignup);
  els.signupCancel.addEventListener('click', () => showSignup(false));
  els.signupBack.addEventListener('click', () => showSignup(false));

  els.signupForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    els.signupError.hidden = true;
    els.signupBtn.disabled = true;
    els.signupBtn.textContent = '보내는 중…';
    try {
      await submitSignup();
      els.signupForm.reset();
      showSignup(false, true);
    } catch (err) {
      els.signupError.textContent = err.message;
      els.signupError.hidden = false;
      els.signupBtn.disabled = false;
      els.signupBtn.textContent = '신청하기';
    }
  });
}

els.themeBtn.addEventListener('click', toggleTheme);
els.lockBtn.addEventListener('click', lockUp);
// 글에서 뒤로 가면 채권동향 목록으로 (첫 칸이 레이더가 된 뒤로 #/ 은 레이더다)
els.backBtn.addEventListener('click', () => { location.hash = state.radar ? '#/x/posts' : '#/'; });
els.brand.addEventListener('click', () => { location.hash = '#/'; });
window.addEventListener('hashchange', route);
window.addEventListener('scroll', onScroll, { passive: true });

if ('serviceWorker' in navigator) {
  // 새 서비스워커가 자리를 잡으면(= CSS/JS 를 새로 배포했으면) 한 번 새로 고친다.
  // 잠금은 sessionStorage 에 남고 주소(#)도 그대로라 보던 화면으로 돌아온다.
  // 처음 설치될 때는 바꿀 옛 화면이 없으므로 건너뛴다.
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    location.reload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then((reg) => {
      // 홈 화면에 깐 앱은 닫지 않고 다시 열면 페이지를 새로 받지 않는다.
      // 그래서 고친 화면이 안 보였다. 돌아올 때마다 새 배포가 있는지 묻는다.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    }).catch(() => { /* 오프라인 캐시는 없어도 동작 */ });
  });
}

boot();
