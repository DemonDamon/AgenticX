/**
 * 项目预设头像：8 款 100% 纯本地 SVG data URI（零外部 CDN / 网络请求）。
 * 每款为 120×120 圆角方形风景 / 几何插画，深色 / 暗灰 / 浅色主题下均锐利。
 */

export type ProjectAvatarPreset = {
  id: string;
  key: string;
  label: string;
  dataUrl: string;
};

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const SVG_OPEN =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">';

const MEADOW = `${SVG_OPEN}<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7dd3fc"/><stop offset="0.55" stop-color="#bae6fd"/><stop offset="1" stop-color="#e0f2fe"/></linearGradient><linearGradient id="h1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4ade80"/><stop offset="1" stop-color="#16a34a"/></linearGradient><linearGradient id="h2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22c55e"/><stop offset="1" stop-color="#15803d"/></linearGradient><radialGradient id="sun" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#fef9c3"/><stop offset="0.55" stop-color="#fde68a"/><stop offset="1" stop-color="#f59e0b" stop-opacity="0"/></radialGradient></defs><rect width="120" height="120" fill="url(#s)"/><circle cx="88" cy="30" r="26" fill="url(#sun)"/><circle cx="88" cy="30" r="11" fill="#fbbf24"/><ellipse cx="30" cy="26" rx="16" ry="6" fill="#ffffff" opacity="0.85"/><ellipse cx="42" cy="22" rx="12" ry="5" fill="#ffffff" opacity="0.7"/><path d="M0 62 Q30 42 62 56 T120 50 V120 H0 Z" fill="url(#h1)" opacity="0.75"/><path d="M0 78 Q34 58 72 72 T120 70 V120 H0 Z" fill="url(#h2)"/><path d="M0 96 Q40 80 80 92 T120 90 V120 H0 Z" fill="#14532d" opacity="0.55"/><g fill="#ffffff"><circle cx="22" cy="100" r="2.2"/><circle cx="46" cy="108" r="1.8"/><circle cx="74" cy="102" r="2.2"/><circle cx="98" cy="110" r="1.8"/><circle cx="60" cy="114" r="1.6"/></g><g fill="#fde68a"><circle cx="34" cy="106" r="1.7"/><circle cx="86" cy="108" r="1.7"/><circle cx="12" cy="112" r="1.5"/></g></svg>`;

const HORIZON = `${SVG_OPEN}<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#38bdf8"/><stop offset="0.6" stop-color="#a5f3fc"/><stop offset="1" stop-color="#fef9c3"/></linearGradient><linearGradient id="v" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#86efac"/><stop offset="1" stop-color="#166534"/></linearGradient></defs><rect width="120" height="120" fill="url(#s)"/><g fill="none" stroke-linecap="round"><path d="M14 78 A46 46 0 0 1 106 78" stroke="#f87171" stroke-width="6" opacity="0.85"/><path d="M23 78 A37 37 0 0 1 97 78" stroke="#fb923c" stroke-width="6" opacity="0.85"/><path d="M32 78 A28 28 0 0 1 88 78" stroke="#facc15" stroke-width="6" opacity="0.9"/><path d="M41 78 A19 19 0 0 1 79 78" stroke="#4ade80" stroke-width="6" opacity="0.9"/><path d="M50 78 A10 10 0 0 1 70 78" stroke="#38bdf8" stroke-width="6" opacity="0.9"/></g><path d="M0 78 L34 58 L52 78 L72 52 L96 72 L120 60 V120 H0 Z" fill="url(#v)" opacity="0.9"/><path d="M0 92 Q30 80 58 88 T120 86 V120 H0 Z" fill="#14532d" opacity="0.65"/><path d="M52 78 L60 108 L68 78 Q60 84 52 78 Z" fill="#0ea5e9" opacity="0.8"/><circle cx="24" cy="24" r="8" fill="#fde047"/><g fill="#ffffff" opacity="0.85"><ellipse cx="92" cy="20" rx="13" ry="5"/><ellipse cx="100" cy="16" rx="9" ry="4"/></g></svg>`;

const CLOUDSEA = `${SVG_OPEN}<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#312e81"/><stop offset="0.45" stop-color="#7c3aed"/><stop offset="0.75" stop-color="#f472b6"/><stop offset="1" stop-color="#fb923c"/></linearGradient><radialGradient id="sun" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#fff7ed"/><stop offset="0.4" stop-color="#fed7aa"/><stop offset="1" stop-color="#fb923c" stop-opacity="0"/></radialGradient></defs><rect width="120" height="120" fill="url(#s)"/><g fill="#ffffff"><circle cx="20" cy="18" r="1.4"/><circle cx="52" cy="10" r="1.1"/><circle cx="84" cy="22" r="1.3"/><circle cx="104" cy="12" r="1.1"/><circle cx="38" cy="30" r="1"/></g><circle cx="60" cy="62" r="30" fill="url(#sun)"/><circle cx="60" cy="62" r="14" fill="#ffedd5"/><path d="M0 74 Q20 62 40 72 T80 70 T120 72 V120 H0 Z" fill="#ffffff" opacity="0.55"/><path d="M0 86 Q24 74 48 84 T96 82 T120 86 V120 H0 Z" fill="#ffffff" opacity="0.78"/><path d="M0 100 Q28 90 56 99 T120 98 V120 H0 Z" fill="#ffffff"/><ellipse cx="30" cy="96" rx="18" ry="7" fill="#ffffff"/><ellipse cx="88" cy="104" rx="20" ry="8" fill="#ffffff"/></svg>`;

const PRISM = `${SVG_OPEN}<defs><linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0f172a"/><stop offset="1" stop-color="#1e1b4b"/></linearGradient><linearGradient id="f1" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#22d3ee"/><stop offset="1" stop-color="#818cf8"/></linearGradient><linearGradient id="f2" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f472b6"/><stop offset="1" stop-color="#a78bfa"/></linearGradient><linearGradient id="f3" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#facc15"/><stop offset="1" stop-color="#fb923c"/></linearGradient></defs><rect width="120" height="120" fill="url(#b)"/><g fill="#ffffff"><circle cx="16" cy="18" r="1.4"/><circle cx="100" cy="26" r="1.2"/><circle cx="90" cy="98" r="1.3"/><circle cx="20" cy="100" r="1.1"/></g><polygon points="60,14 96,52 82,102 38,102 24,52" fill="url(#f1)" opacity="0.92"/><polygon points="60,14 96,52 60,62" fill="url(#f2)" opacity="0.9"/><polygon points="60,14 60,62 24,52" fill="#34d399" opacity="0.85"/><polygon points="24,52 60,62 38,102" fill="url(#f3)" opacity="0.9"/><polygon points="60,62 96,52 82,102" fill="#38bdf8" opacity="0.8"/><polygon points="38,102 60,62 82,102" fill="#e879f9" opacity="0.75"/><path d="M60 14 L60 62" stroke="#ffffff" stroke-width="1.6" opacity="0.7"/><circle cx="60" cy="62" r="4" fill="#ffffff"/><ellipse cx="60" cy="108" rx="34" ry="5" fill="#818cf8" opacity="0.35"/></svg>`;

const ORB = `${SVG_OPEN}<defs><linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#082f49"/><stop offset="0.55" stop-color="#155e75"/><stop offset="1" stop-color="#134e4a"/></linearGradient><radialGradient id="orb" cx="0.35" cy="0.3" r="0.85"><stop offset="0" stop-color="#ecfeff"/><stop offset="0.35" stop-color="#67e8f9"/><stop offset="0.7" stop-color="#06b6d4"/><stop offset="1" stop-color="#0369a1"/></radialGradient><linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a5f3fc" stop-opacity="0"/><stop offset="1" stop-color="#22d3ee" stop-opacity="0.5"/></linearGradient></defs><rect width="120" height="120" fill="url(#b)"/><circle cx="18" cy="22" r="1.5" fill="#ffffff" opacity="0.9"/><circle cx="102" cy="18" r="1.2" fill="#ffffff" opacity="0.8"/><circle cx="96" cy="96" r="1.4" fill="#ffffff" opacity="0.7"/><path d="M0 96 Q30 86 60 94 T120 92 V120 H0 Z" fill="url(#w)"/><circle cx="60" cy="56" r="36" fill="url(#orb)"/><ellipse cx="46" cy="38" rx="14" ry="9" fill="#ffffff" opacity="0.55" transform="rotate(-24 46 38)"/><path d="M30 68 Q60 82 90 68" fill="none" stroke="#ecfeff" stroke-width="3" stroke-linecap="round" opacity="0.55"/><ellipse cx="60" cy="100" rx="30" ry="6" fill="#22d3ee" opacity="0.3"/><circle cx="60" cy="56" r="36" fill="none" stroke="#a5f3fc" stroke-width="1.4" opacity="0.65"/></svg>`;

const OCEAN = `${SVG_OPEN}<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e0f2fe"/><stop offset="0.45" stop-color="#7dd3fc"/><stop offset="1" stop-color="#0284c7"/></linearGradient><linearGradient id="w1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#38bdf8"/><stop offset="1" stop-color="#0369a1"/></linearGradient><linearGradient id="w2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22d3ee"/><stop offset="1" stop-color="#075985"/></linearGradient></defs><rect width="120" height="120" fill="url(#s)"/><circle cx="26" cy="24" r="10" fill="#fde047"/><circle cx="26" cy="24" r="16" fill="#fef08a" opacity="0.35"/><ellipse cx="86" cy="20" rx="15" ry="5.5" fill="#ffffff" opacity="0.9"/><ellipse cx="97" cy="16" rx="10" ry="4.5" fill="#ffffff" opacity="0.75"/><path d="M0 58 Q15 46 30 58 T60 58 T90 58 T120 58 V120 H0 Z" fill="url(#w1)" opacity="0.85"/><path d="M0 74 Q15 62 30 74 T60 74 T90 74 T120 74 V120 H0 Z" fill="url(#w2)"/><path d="M0 92 Q15 81 30 92 T60 92 T90 92 T120 92 V120 H0 Z" fill="#0c4a6e"/><g fill="none" stroke="#e0f2fe" stroke-width="2.4" stroke-linecap="round" opacity="0.85"><path d="M10 66 Q20 60 30 66"/><path d="M64 82 Q74 76 84 82"/><path d="M22 102 Q32 96 42 102"/><path d="M84 104 Q94 98 104 104"/></g><path d="M78 40 Q88 52 78 62 Q68 52 78 40 Z" fill="#f8fafc" opacity="0.9"/></svg>`;

const PORTAL = `${SVG_OPEN}<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1e1b4b"/><stop offset="0.5" stop-color="#7c2d12"/><stop offset="0.8" stop-color="#ea580c"/><stop offset="1" stop-color="#fbbf24"/></linearGradient><linearGradient id="d" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fef3c7"/><stop offset="1" stop-color="#f59e0b"/></linearGradient><radialGradient id="glow" cx="0.5" cy="0.55" r="0.55"><stop offset="0" stop-color="#fde68a"/><stop offset="1" stop-color="#f59e0b" stop-opacity="0"/></radialGradient></defs><rect width="120" height="120" fill="url(#s)"/><g fill="#ffffff"><circle cx="16" cy="16" r="1.4"/><circle cx="44" cy="10" r="1.1"/><circle cx="78" cy="14" r="1.3"/><circle cx="104" cy="22" r="1.1"/><circle cx="96" cy="40" r="1"/></g><circle cx="60" cy="68" r="42" fill="url(#glow)"/><path d="M38 104 V56 A22 22 0 0 1 82 56 V104 Z" fill="#292524"/><path d="M44 104 V58 A16 16 0 0 1 76 58 V104 Z" fill="url(#d)"/><circle cx="60" cy="70" r="10" fill="#fff7ed"/><path d="M0 104 H120 L114 120 H6 Z" fill="#1c1917"/><path d="M44 104 H76 L72 112 H48 Z" fill="#fde68a" opacity="0.65"/><path d="M14 112 Q30 104 44 109 T74 109 T106 112" fill="none" stroke="#fbbf24" stroke-width="2" opacity="0.5"/></svg>`;

const DUNES = `${SVG_OPEN}<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fde68a"/><stop offset="0.55" stop-color="#fdba74"/><stop offset="1" stop-color="#fb923c"/></linearGradient><linearGradient id="d1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fbbf24"/><stop offset="1" stop-color="#d97706"/></linearGradient><linearGradient id="d2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f59e0b"/><stop offset="1" stop-color="#92400e"/></linearGradient></defs><rect width="120" height="120" fill="url(#s)"/><circle cx="60" cy="46" r="24" fill="#fff7ed" opacity="0.55"/><circle cx="60" cy="46" r="15" fill="#ffedd5"/><path d="M0 64 Q34 44 68 58 T120 54 V120 H0 Z" fill="url(#d1)" opacity="0.85"/><path d="M0 82 Q38 60 76 76 T120 74 V120 H0 Z" fill="url(#d2)"/><path d="M0 100 Q42 82 84 96 T120 94 V120 H0 Z" fill="#78350f" opacity="0.75"/><path d="M8 76 Q36 62 66 72" fill="none" stroke="#fef3c7" stroke-width="3" stroke-linecap="round" opacity="0.8"/><path d="M14 94 Q44 80 78 92" fill="none" stroke="#fde68a" stroke-width="2.4" stroke-linecap="round" opacity="0.65"/><g fill="#ffffff" opacity="0.7"><circle cx="18" cy="20" r="1.4"/><circle cx="98" cy="16" r="1.2"/><circle cx="104" cy="34" r="1.4"/></g></svg>`;

function preset(id: string, label: string, svg: string): ProjectAvatarPreset {
  return { id, key: `preset:${id}`, label, dataUrl: svgDataUrl(svg) };
}

export const PROJECT_AVATAR_PRESETS: ProjectAvatarPreset[] = [
  preset("meadow", "翠野晴空", MEADOW),
  preset("horizon", "彩虹山谷", HORIZON),
  preset("cloudsea", "云端之境", CLOUDSEA),
  preset("prism", "光影棱镜", PRISM),
  preset("orb", "琉璃水镜", ORB),
  preset("ocean", "蔚蓝潮汐", OCEAN),
  preset("portal", "暮色光门", PORTAL),
  preset("dunes", "暖阳山脊", DUNES),
];

export const DEFAULT_PROJECT_AVATAR: string = PROJECT_AVATAR_PRESETS[0].key;

const PRESET_BY_KEY = new Map(PROJECT_AVATAR_PRESETS.map((p) => [p.key, p]));

function hashSeed(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

export function resolveProjectAvatarSrc(avatarUrl: string | undefined, seed: string): string {
  const value = avatarUrl?.trim() ?? "";
  if (value) {
    const preset = PRESET_BY_KEY.get(value);
    if (preset) return preset.dataUrl;
    if (
      value.startsWith("data:image/") ||
      value.startsWith("http://") ||
      value.startsWith("https://") ||
      value.startsWith("/")
    ) {
      return value;
    }
  }
  const index = hashSeed(seed) % PROJECT_AVATAR_PRESETS.length;
  return PROJECT_AVATAR_PRESETS[index].dataUrl;
}
