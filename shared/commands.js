// Ortak komut katalogu ve ayristirici: hem sunucu terminali hem de istemci
// sohbeti/offline sunucu ayni kurallari kullanir. Istenen tum komutlar burada
// tanimlidir; kisayol/alias yoktur.
//
// Genel kurallar:
//  - Koordinat verilmezse istemcide komut sahibinin konumu (spawn icin +40px),
//    sunucu terminalinde dunya merkezi (0,0) kullanilir (kisa uyari ile).
//  - Hedef oyuncu verilmezse istemcide komut sahibi, sunucu terminalinde isim
//    zorunludur.
//  - on|off|1|0 acik deger belirler; arguman yoksa mevcut durum ters cevrilir.
//  - Deger varsa SET, yoksa GET (ornek: /time, /hp).

export const TELEPORT_BESIDE_OFFSET = 48;
export const SPAWN_NEAR_OFFSET_X = 40;
export const MAX_SPAWN_COUNT = 100;
export const DEFAULT_TILE_SIZE = 32;

// HUD/menu koordinatlari karo birimidir (1 karo = tileSize dunya pikseli).
// Ekranda Y ekseni ters gorunur: dunya y = -karoY * tileSize.
export function tileToWorld(tileX, tileY, tileSize = DEFAULT_TILE_SIZE) {
  const size = Number(tileSize) > 0 ? Number(tileSize) : DEFAULT_TILE_SIZE;
  return {
    x: Number(tileX) * size,
    y: -Number(tileY) * size
  };
}

// Dunya pikselini HUD'da gosterilen karo koordinatina cevirir (MainScene ile
// ayni yuvarlama: x = round(worldX / tileSize), y = round(-worldY / tileSize)).
export function worldToTile(worldX, worldY, tileSize = DEFAULT_TILE_SIZE) {
  const size = Number(tileSize) > 0 ? Number(tileSize) : DEFAULT_TILE_SIZE;
  const x = Math.round((Number(worldX) || 0) / size);
  const y = Math.round(-(Number(worldY) || 0) / size);
  return { x: x === 0 ? 0 : x, y: y === 0 ? 0 : y };
}

export const TIME_PRESETS = {
  day: { hour: 8, minute: 0, label: 'gunduz' },
  noon: { hour: 12, minute: 0, label: 'gunduz' },
  night: { hour: 22, minute: 0, label: 'gece' }
};

const SPECS = {
  help: {
    contexts: ['client', 'server'],
    usage: { client: '/help', server: '/help' },
    desc: 'Komutlari ve kullanimlarini listeler.'
  },
  op: {
    contexts: ['server'],
    usage: { server: '/op <kullanici_adi>' },
    desc: 'Kullanicinin yonetici (op) yetkisini acar/kapatir.'
  },
  exit: {
    contexts: ['server'],
    usage: { server: '/exit' },
    desc: 'Sunucuyu guvenli sekilde kapatir.'
  },
  hitbox: {
    contexts: ['client', 'server'],
    adminOnly: true,
    usage: { client: '/hitbox [on|off|1|0]', server: '/hitbox [on|off|1|0]' },
    desc: 'Hitbox/collider cizimini acar/kapatir.'
  },
  grid: {
    contexts: ['client', 'server'],
    adminOnly: true,
    usage: { client: '/grid [on|off|1|0]', server: '/grid [on|off|1|0]' },
    desc: 'Dunya chunk sinirlarini acar/kapatir.'
  },
  ray: {
    contexts: ['client', 'server'],
    adminOnly: true,
    usage: { client: '/ray [on|off|1|0]', server: '/ray [on|off|1|0]' },
    desc: '8 yonlu dusman isin/gorus cizgilerini acar/kapatir.'
  },
  ai: {
    contexts: ['client', 'server'],
    adminOnly: true,
    usage: { client: '/ai [on|off|1|0]', server: '/ai [on|off|1|0]' },
    desc: 'Dusman AI durum etiketlerini ve hedef cizgilerini acar/kapatir.'
  },
  time: {
    contexts: ['client', 'server'],
    usage: {
      client: '/time [SS:DD | day | noon | night]',
      server: '/time [SS:DD | day | noon | night]'
    },
    desc: 'Saati gosterir (degersiz) veya ayarlar.'
  },
  hp: {
    contexts: ['client', 'server'],
    adminOnly: true,
    usage: {
      client: '/hp [isim] [miktar]',
      server: '/hp <isim> [miktar]'
    },
    desc: 'Can durumunu gosterir veya ayarlar.'
  },
  heal: {
    contexts: ['client', 'server'],
    adminOnly: true,
    usage: {
      client: '/heal [isim]',
      server: '/heal <isim>'
    },
    desc: 'Hedefin canini tamamen doldurur.'
  },
  invincible: {
    contexts: ['client', 'server'],
    adminOnly: true,
    usage: {
      client: '/invincible [isim] [on|off|1|0]',
      server: '/invincible <isim> [on|off|1|0]'
    },
    desc: 'Dokunulmazligi acar/kapatir.'
  },
  give: {
    contexts: ['client', 'server'],
    adminOnly: true,
    usage: {
      client: '/give [isim] <esya_id> [adet]',
      server: '/give <isim> <esya_id> [adet]'
    },
    desc: 'Oyuncuya esya ekler (varsayilan adet 1).'
  },
  tp: {
    contexts: ['client', 'server'],
    adminOnly: true,
    usage: {
      client: '/tp [isim] <x> <y> | /tp [isim] <hedef_oyuncu>',
      server: '/tp <isim> <x> <y> | /tp <isim> <hedef_oyuncu>'
    },
    desc: 'Oyuncuyu HUD karo koordinatina (x y) veya baska oyuncunun yanina isinlar.'
  },
  spawn: {
    contexts: ['client', 'server'],
    adminOnly: true,
    usage: {
      client: '/spawn <yaratik_tipi> [adet] [x] [y]',
      server: '/spawn <yaratik_tipi> [adet] [x] [y]'
    },
    desc: 'Yaratik dogurur (varsayilan adet 1; x y karo koordinatidir).'
  },
  who: {
    contexts: ['client', 'server'],
    usage: { client: '/who', server: '/who' },
    desc: 'Sunucudaki cevrimici oyunculari listeler.'
  },
  where: {
    contexts: ['client', 'server'],
    usage: {
      client: '/where [isim]',
      server: '/where <isim>'
    },
    desc: 'Oyuncunun HUD karo koordinatini gosterir.'
  },
  stats: {
    contexts: ['client', 'server'],
    usage: {
      client: '/stats [isim]',
      server: '/stats <isim>'
    },
    desc: 'Oyuncunun toplama istatistiklerini ve başarım sayısını gösterir.'
  },
  achievements: {
    contexts: ['client', 'server'],
    usage: {
      client: '/achievements',
      server: '/achievements <isim>'
    },
    desc: 'Başarımları ve açılıp açılmadığını listeler.'
  },
  roll: {
    contexts: ['client', 'server'],
    usage: {
      client: '/roll [en fazla]',
      server: '/roll [en fazla]'
    },
    desc: '1 ile verilen sayi (varsayilan 100) arasinda zar atar.'
  },
  top: {
    contexts: ['client', 'server'],
    usage: { client: '/top', server: '/top' },
    desc: 'Cevrimici oyunculari seviyeye ve deneyime gore siralar.'
  },
  'reset-server': {
    contexts: ['server'],
    usage: { server: '/reset-server' },
    desc: 'Dunyayi, kalici dunya verisini ve yetki listesini sifirlar (15 sn icinde ikinci onay).'
  }
};


export function isCommand(text) {
  return String(text || '').trim().startsWith('/');
}

export function commandNames(context = 'client') {
  return Object.entries(SPECS)
    .filter(([, spec]) => spec.contexts.includes(context))
    .map(([name]) => name);
}

export function commandUsage(name, context = 'client') {
  const spec = SPECS[name];
  if (!spec) return '';
  return spec.usage[context] || spec.usage.server || spec.usage.client || '';
}

export function usageError(name, context = 'client', prefix = '') {
  const usage = commandUsage(name, context);
  const base = usage ? `Kullanim: ${usage}` : 'Kullanim: /help';
  return prefix ? `${prefix} ${base}` : base;
}

export function helpText(context = 'client') {
  const lines = ['Komutlar:'];
  for (const [name, spec] of Object.entries(SPECS)) {
    if (!spec.contexts.includes(context)) continue;
    const usage = spec.usage[context] || spec.usage.server || spec.usage.client;
    lines.push(`${usage} - ${spec.desc}`);
  }
  return lines.join('\n');
}

export function formatClock(hour, minute) {
  const h = Number.isFinite(Number(hour)) ? Number(hour) : 0;
  const m = Number.isFinite(Number(minute)) ? Number(minute) : 0;
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

export function clockPartsFromMs(ms, dayLength) {
  const length = Number(dayLength) > 0 ? Number(dayLength) : 15 * 60 * 1000;
  const wrapped = ((Number(ms) % length) + length) % length;
  const totalMinutes = Math.floor((wrapped / length) * 24 * 60);
  const hour = Math.floor(totalMinutes / 60) % 24;
  const minute = totalMinutes % 60;
  return { hour, minute, text: formatClock(hour, minute) };
}

// Gun/gece dongusu ile ayni esikler (05-07 safak, 07-17 gunduz, 17-19 gun batimi).
export function timePeriod(hour) {
  const h = Number(hour) || 0;
  if (h >= 5 && h < 7) return 'safak';
  if (h >= 7 && h < 17) return 'gunduz';
  if (h >= 17 && h < 19) return 'gun batimi';
  return 'gece';
}

export function parseTimeArg(value) {
  const token = String(value || '').trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(TIME_PRESETS, token)) {
    const preset = TIME_PRESETS[token];
    return { hour: preset.hour, minute: preset.minute, preset: token };
  }
  const match = /^(\d{1,2}):(\d{1,2})$/.exec(token);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute, preset: null };
}

function parseToggleToken(value) {
  const token = String(value || '').trim().toLowerCase();
  if (token === 'on' || token === '1') return true;
  if (token === 'off' || token === '0') return false;
  return null;
}

function parseCoordinateToken(value) {
  const token = String(value || '').trim();
  if (!/^[-+]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(token)) return null;
  const number = Number(token);
  return Number.isFinite(number) ? number : null;
}

function parseNonNegativeInt(value) {
  const token = String(value || '').trim();
  if (!/^\d+$/.test(token)) return null;
  const number = Number(token);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function parsePositiveInt(value, max = Infinity) {
  const token = String(value || '').trim();
  if (!/^\d+$/.test(token)) return null;
  const number = Number(token);
  if (!Number.isSafeInteger(number) || number < 1 || number > max) return null;
  return number;
}

function looksNumeric(value) {
  return /^[-+]?(?:\d|\.\d)/.test(String(value || '').trim());
}

export function normalizeCommandKey(value) {
  let text = String(value || '').trim();
  if (typeof text.toLocaleLowerCase === 'function') {
    try {
      text = text.toLocaleLowerCase('tr-TR');
    } catch (error) {
      text = text.toLowerCase();
    }
  } else {
    text = text.toLowerCase();
  }
  text = text.replace(/i\u0307/g, 'i');
  const map = {
    '\u0131': 'i', // ı
    '\u015f': 's', // ş
    '\u00e7': 'c', // ç
    '\u011f': 'g', // ğ
    '\u00f6': 'o', // ö
    '\u00fc': 'u', // ü
    '\u00e2': 'a', // â
    '\u00ee': 'i', // î
    '\u00fb': 'u'  // û
  };
  text = text.replace(/[\u0131\u015f\u00e7\u011f\u00f6\u00fc\u00e2\u00ee\u00fb]/g, (ch) => map[ch] || ch);
  text = text.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return text;
}

export function resolveEnemyName(input, enemyNames = []) {
  const wanted = normalizeCommandKey(input);
  if (!wanted) return null;
  for (const name of enemyNames || []) {
    if (normalizeCommandKey(name) === wanted) return name;
  }
  return null;
}

function parseToggleCommand(name, args, context) {
  if (args.length > 1) return { error: usageError(name, context) };
  if (args.length === 0) return { mode: null };
  const mode = parseToggleToken(args[0]);
  if (mode === null) return { error: usageError(name, context) };
  return { mode };
}

function parseTimeCommand(args, context) {
  if (args.length === 0) return { action: 'get' };
  if (args.length > 1) return { error: usageError('time', context) };
  const parsed = parseTimeArg(args[0]);
  if (!parsed) return { error: usageError('time', context) };
  return { action: 'set', hour: parsed.hour, minute: parsed.minute, preset: parsed.preset };
}

function parseHpCommand(args, context) {
  const usage = () => usageError('hp', context);
  const missingName = () => usageError('hp', context, 'Oyuncu adi gerekli.');
  if (context === 'client') {
    if (args.length === 0) return { targetName: null, amount: null };
    if (args.length === 1) {
      const amount = parseNonNegativeInt(args[0]);
      if (amount !== null) return { targetName: null, amount };
      if (looksNumeric(args[0])) return { error: usage() };
      return { targetName: args[0], amount: null };
    }
    if (args.length === 2) {
      if (looksNumeric(args[0])) return { error: usage() };
      const amount = parseNonNegativeInt(args[1]);
      if (amount === null) return { error: usage() };
      return { targetName: args[0], amount };
    }
    return { error: usage() };
  }
  if (args.length === 0) return { error: missingName() };
  if (args.length === 1) {
    if (looksNumeric(args[0])) return { error: missingName() };
    return { targetName: args[0], amount: null };
  }
  if (args.length === 2) {
    if (looksNumeric(args[0])) return { error: missingName() };
    const amount = parseNonNegativeInt(args[1]);
    if (amount === null) return { error: usage() };
    return { targetName: args[0], amount };
  }
  return { error: usage() };
}

function parseOptionalTargetCommand(name, args, context) {
  if (args.length === 0) {
    if (context === 'client') return { targetName: null };
    return { error: usageError(name, context, 'Oyuncu adi gerekli.') };
  }
  if (args.length === 1) return { targetName: args[0] };
  return { error: usageError(name, context) };
}

function parseHealCommand(args, context) {
  const usage = () => usageError('heal', context);
  if (context === 'client') {
    if (args.length === 0) return { targetName: null };
    if (args.length === 1) return { targetName: args[0] };
    return { error: usage() };
  }
  if (args.length === 0) {
    return { error: usageError('heal', context, 'Oyuncu adi gerekli.') };
  }
  if (args.length === 1) return { targetName: args[0] };
  return { error: usage() };
}

function parseInvincibleCommand(args, context) {
  const usage = () => usageError('invincible', context);
  const missingName = () => usageError('invincible', context, 'Oyuncu adi gerekli.');
  if (context === 'client') {
    if (args.length === 0) return { targetName: null, mode: null };
    if (args.length === 1) {
      const mode = parseToggleToken(args[0]);
      if (mode !== null) return { targetName: null, mode };
      return { targetName: args[0], mode: null };
    }
    if (args.length === 2) {
      const mode = parseToggleToken(args[1]);
      if (mode === null) return { error: usage() };
      return { targetName: args[0], mode };
    }
    return { error: usage() };
  }
  if (args.length === 0) return { error: missingName() };
  if (args.length === 1) {
    if (parseToggleToken(args[0]) !== null) return { error: missingName() };
    return { targetName: args[0], mode: null };
  }
  if (args.length === 2) {
    if (parseToggleToken(args[0]) !== null) return { error: missingName() };
    const mode = parseToggleToken(args[1]);
    if (mode === null) return { error: usage() };
    return { targetName: args[0], mode };
  }
  return { error: usage() };
}

function parseGiveCommand(args, context) {
  const usage = () => usageError('give', context);
  if (context === 'client') {
    if (args.length === 0) return { error: usage() };
    if (args.length === 1) {
      return { targetName: null, itemId: args[0], count: 1 };
    }
    if (args.length === 2) {
      const count = parsePositiveInt(args[1]);
      if (count !== null) return { targetName: null, itemId: args[0], count };
      if (looksNumeric(args[1])) return { error: usage() };
      return { targetName: args[0], itemId: args[1], count: 1 };
    }
    if (args.length === 3) {
      const count = parsePositiveInt(args[2]);
      if (count === null) return { error: usage() };
      return { targetName: args[0], itemId: args[1], count };
    }
    return { error: usage() };
  }
  if (args.length < 2) {
    const prefix = args.length === 0 ? 'Oyuncu adi ve esya gerekli.' : 'Esya ve oyuncu adi gerekli.';
    return { error: usageError('give', context, prefix) };
  }
  if (args.length === 2) {
    return { targetName: args[0], itemId: args[1], count: 1 };
  }
  if (args.length === 3) {
    const count = parsePositiveInt(args[2]);
    if (count === null) return { error: usage() };
    return { targetName: args[0], itemId: args[1], count };
  }
  return { error: usage() };
}

function parseTpCommand(args, context) {
  const usage = () => usageError('tp', context);
  const missingName = () => usageError('tp', context, 'Oyuncu adi gerekli.');
  if (args.length === 0) return { error: usage() };
  const numbers = args.map(parseCoordinateToken);
  if (args.length === 1) {
    if (numbers[0] !== null) return { error: usage() };
    if (context === 'client') {
      return { targetName: null, mode: 'player', destName: args[0] };
    }
    return { error: missingName() };
  }
  if (args.length === 2) {
    const bothNumbers = numbers[0] !== null && numbers[1] !== null;
    if (bothNumbers) {
      if (context === 'client') {
        return { targetName: null, mode: 'coords', x: numbers[0], y: numbers[1] };
      }
      return { error: missingName() };
    }
    const neitherNumber = numbers[0] === null && numbers[1] === null;
    if (neitherNumber) {
      return { targetName: args[0], mode: 'player', destName: args[1] };
    }
    return { error: usage() };
  }
  if (args.length === 3) {
    if (numbers[0] !== null || numbers[1] === null || numbers[2] === null) {
      return { error: usage() };
    }
    return {
      targetName: args[0],
      mode: 'coords',
      x: numbers[1],
      y: numbers[2]
    };
  }
  return { error: usage() };
}

function parseSpawnCommand(args, context, options) {
  const usage = () => usageError('spawn', context);
  if (args.length === 0) return { error: usage() };
  const enemyNames = Array.isArray(options.enemyNames) ? options.enemyNames : null;
  let typeCount = 1;
  let enemyName = args[0];
  if (enemyNames && enemyNames.length) {
    let best = null;
    const maxTokens = Math.min(args.length, 4);
    for (let len = 1; len <= maxTokens; len++) {
      const candidate = args.slice(0, len).join(' ');
      const resolved = resolveEnemyName(candidate, enemyNames);
      if (resolved) best = { len, name: resolved };
    }
    if (!best) {
      return {
        error: usageError('spawn', context, `Bilinmeyen yaratik tipi: ${args[0]}.`)
      };
    }
    typeCount = best.len;
    enemyName = best.name;
  }
  const rest = args.slice(typeCount);
  let count = 1;
  let x = null;
  let y = null;
  if (rest.length === 1) {
    count = parsePositiveInt(rest[0], MAX_SPAWN_COUNT);
    if (count === null) return { error: usage() };
  } else if (rest.length === 2) {
    return { error: usage() };
  } else if (rest.length === 3) {
    count = parsePositiveInt(rest[0], MAX_SPAWN_COUNT);
    const px = parseCoordinateToken(rest[1]);
    const py = parseCoordinateToken(rest[2]);
    if (count === null || px === null || py === null) return { error: usage() };
    x = px;
    y = py;
  } else if (rest.length > 3) {
    return { error: usage() };
  }
  const coordsDefaulted = x === null || y === null;
  let warning = null;
  if (coordsDefaulted) {
    if (context === 'client') {
      const issuer = options.issuer || {};
      x = (Number.isFinite(Number(issuer.x)) ? Number(issuer.x) : 0) + SPAWN_NEAR_OFFSET_X;
      y = Number.isFinite(Number(issuer.y)) ? Number(issuer.y) : 0;
    } else {
      x = 0;
      y = 0;
      warning = 'Koordinat verilmedi; dunya merkezi (0, 0) kullaniliyor.';
    }
  }
  return { enemyName, count, x, y, coordsDefaulted, warning };
}

// Metni ayristirir ve komuta ozel argumanlari da dogrular.
// Donus: { isCommand, ok, name, args, context, ... } veya { isCommand:true, ok:false, error }
export function parseCommand(text, options = {}) {
  const context = options.context === 'server' ? 'server' : 'client';
  const raw = String(text || '').trim();
  if (!raw.startsWith('/')) {
    return { isCommand: false, ok: false, error: null };
  }
  const parts = raw.slice(1).split(/\s+/).filter(Boolean);
  if (!parts.length) {
    return { isCommand: true, ok: false, name: '', args: [], error: usageError('help', context, 'Bos komut.') };
  }
  const name = parts[0].toLowerCase();
  const args = parts.slice(1);
  const spec = SPECS[name];
  if (!spec || !spec.contexts.includes(context)) {
    return {
      isCommand: true,
      ok: false,
      name,
      args,
      error: `Bilinmeyen komut: /${name} ${usageError('help', context)}`
    };
  }
  const base = { isCommand: true, ok: true, name, args, context };
  if (name === 'help' || name === 'exit' || name === 'reset-server' || name === 'who' || name === 'top') {
    if (args.length) return { ...base, ok: false, error: usageError(name, context) };
    return base;
  }
  if (name === 'roll') {
    if (args.length === 0) return { ...base, max: 100 };
    if (args.length === 1) {
      const max = parsePositiveInt(args[0], 1000000);
      if (max === null) return { ...base, ok: false, error: usageError('roll', context) };
      return { ...base, max };
    }
    return { ...base, ok: false, error: usageError('roll', context) };
  }
  if (name === 'achievements') {
    if (args.length === 0) {
      if (context === 'client') return { ...base, targetName: null };
      return { ...base, ok: false, error: usageError('achievements', context, 'Oyuncu adi gerekli.') };
    }
    if (args.length === 1) return { ...base, targetName: args[0] };
    return { ...base, ok: false, error: usageError('achievements', context) };
  }
  if (name === 'where' || name === 'stats') {
    const parsed = parseOptionalTargetCommand(name, args, context);
    return parsed.error ? { ...base, ok: false, error: parsed.error } : { ...base, ...parsed };
  }
  if (name === 'op') {
    if (args.length !== 1) return { ...base, ok: false, error: usageError('op', context) };
    return { ...base, targetName: args[0] };
  }
  if (name === 'hitbox' || name === 'grid' || name === 'ray' || name === 'ai') {
    const parsed = parseToggleCommand(name, args, context);
    return parsed.error ? { ...base, ok: false, error: parsed.error } : { ...base, ...parsed };
  }
  if (name === 'time') {
    const parsed = parseTimeCommand(args, context);
    return parsed.error ? { ...base, ok: false, error: parsed.error } : { ...base, ...parsed };
  }
  if (name === 'hp') {
    const parsed = parseHpCommand(args, context);
    return parsed.error ? { ...base, ok: false, error: parsed.error } : { ...base, ...parsed };
  }
  if (name === 'heal') {
    const parsed = parseHealCommand(args, context);
    return parsed.error ? { ...base, ok: false, error: parsed.error } : { ...base, ...parsed };
  }
  if (name === 'invincible') {
    const parsed = parseInvincibleCommand(args, context);
    return parsed.error ? { ...base, ok: false, error: parsed.error } : { ...base, ...parsed };
  }
  if (name === 'give') {
    const parsed = parseGiveCommand(args, context);
    return parsed.error ? { ...base, ok: false, error: parsed.error } : { ...base, ...parsed };
  }
  if (name === 'tp') {
    const parsed = parseTpCommand(args, context);
    return parsed.error ? { ...base, ok: false, error: parsed.error } : { ...base, ...parsed };
  }
  if (name === 'spawn') {
    const parsed = parseSpawnCommand(args, context, options);
    return parsed.error ? { ...base, ok: false, error: parsed.error } : { ...base, ...parsed };
  }
  return { ...base, ok: false, error: usageError('help', context) };
}
