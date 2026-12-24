# Mapex.io

Mapex.io, tarayıcıda çalışan 2D kuşbakışı pixel art bir hayatta kalma, toplama
ve keşif oyunudur. Yeşil çayırlar, göller ve ormanlarla dolu sonsuz bir dünyada
doğarsın; ağaçları keser, taşları toplarsın, canavarlarla savaşır ve günlerin
hayatta kalmaya çalışırsın. Tek başına ya da arkadaşlarınla oynayabilirsin.

![Oyundan bir görünüm](image.png)

Felsefe basit: **başlaması kolay, ustalaşması zor.** Tüm içerik JSON
dosyalarından yönetilir; yeni bir şey eklemek için çoğu zaman tek satır JSON
yeterlidir.

## Özellikler

- **Açık, sonsuz ve deterministik dünya** — Harita prosedürel üretilir ama
  her oyuncu aynı dünyayı görür: çayırlar, göller, ağaçlar, kayalar, kütükler,
  çiçekler, gaz lambaları. Başlangıç bölgesi yeşil **ovalar**dır; dışarıda
  ağaç ve çalıların sıklaştığı **ormanlar** ile turuncu zeminli **çöller**
  birbirini izler.
- **Görev ve etkinlik sistemi** — İlk girişte kontrolleri anlatan, başlamak
  için yol gösteren üst şeritler; kalıcı görevler ve tamamlanınca kaybolan
  bildirimler.
- **Başarımlar** — Ağaç kesmek, canavar avlamak, 5 gün hayatta kalmak, üretim
  yapmak ve çok oyunculuda rakip devirmek gibi hedefler; altın ödülleri ve
  eğlenceli isimleriyle.
- **Yaratıklar** — Kırmızı Beyin sürüleri, Mor Canavar, Ateş Canavarı,
  buz mermisiyle yavaşlatan Kırağı Cadısı ve yalnızca çöllerde beliren Kum
  Hayaleti; her türün kendi **saat penceresi** ve **felsefesi** vardır.
  Şafak Sürüsü kalabalıkta güçlenir, Gece Avcısı arkadan vurur ve geri
  çekilir, Kor Topçusu yelpaze atışı yapar, Kırağı Dokuyucusu ışınlanır, Çöl
  Serabı oyuncunun yanına sıçrar; Harabe Muhafızı yuvasından ayrılmaz. Kanlı
  ay tüm doğal türleri uyandırır. `N` ile açılan **Canavar Günlüğü** türlerin
  saatlerini, felsefelerini, ganimetlerini ve av sayılarını gösterir.
- **Vahşi hayat** — Geyik, tavşan, tilki, yaban domuzu, boğa ve diğer
  hayvanlar biyomlara ve saat pencerelerine göre doğar; otçullar kaçar,
  saldırganlar bölgelerini korur. Gece (19:30-04:30) orman ve ovalarda dolaşan
  **Kurt** sürüsü saldırgandır; avından Kurt Dişi düşer (5 kurt avı "Gece
  Avcısı" başarımını açar). Kurt Dişi'nden Taş Mızrak'ı yükselten, daha güçlü
  ve dayanıklı **Kurt Dişi Mızrağı** üretilir.
- **Gündüz / gece döngüsü** — 1 oyun günü 15 gerçek dakikadır. Gece karanlık
  çöker; oyuncunun ışığı, gaz lambaları ve ateş böcekleri görünür olur.
- **Savaş ve enerji** — Sol tıkla yumruk at, Shift ile koş; enerji tükenince
  yavaşlarsın. Ölünce envanterinin yarısı yere düşer; ölüm ve doğuş
  animasyonlarıyla rastgele bir noktada (her koordinat -100..100) yeniden
  doğarsın; çadır kurduysan en yakın çadırında canlanırsın. Uzak oyuncuların
  baş üstünde can barları görünür. Alet ve silahların dayanıklılığı dolar;
  kritik seviyede ve kırılınca Türkçe uyarı alırsın, onarım tarifiyle tamir
  edersin. Canın %30'un altında ekran kenarları kalp atışıyla kırmızı nabız
  atar.
- **Toplama, envanter ve üretim** — 15 slotluk envanter, 5 slotluk hotbar ve
  tarifle eşya üretme. Kırılan nesnelerden düşen eşyaları herkes görebilir;
  aynı türden yerdeki tüm düşenler tek seferde ve atomik olarak toplanır.
  Üretim paneli açılınca envanter sola kayar; tarif paneli ekran kenarına yapışmadan sağdaki alanı kullanır.
- **Canlı ana menü** — Menü arka planı her açılışta rastgele bir noktadan
  yavaşça sağa kayar; günün saatine uygun yaratıklar ortaya çıkabilir.
- **Türkçe sohbet** — Genel sohbet, özel mesaj (`#isim mesaj`) ve bahsetme
  (`@isim`); ayrıca sohbetten çalışan yönetici/kolaylaştırıcı komutları.
- **Çok oyunculu ve kalıcı dünya** — Sunucu yetkilidir: kesilen nesneler,
  yerdeki eşyalar, envanter, saat ve başarımlar sunucuda tutulur. Kayıtlı
  hesaplar için kalıcılık PostgreSQL/Prisma ile sağlanır; veritabanı yoksa
  sunucu bellek içi modda eksiksiz çalışır.
- **Seviye ve deneyim (XP)** — Ağaç kesmek, avlamak, üretim yapmak ve başarım
  açmak XP kazandırır; seviye atlayınca şerit bildirimi gelir.
- **Silahlar ve yapılar** — Tahta/taş kılıç, bıçak, mızrak, balta ve Taş
  Balyoz (hedefi engel/su önüne kadar geri iter) hasarı, menzili, hızı ya da
  kesme hızını değiştirir; Buz Hançeri vuruşta düşmanı yavaşlatır. Kamp ateşi,
  çadır, meşale, sandık, fıçı, taş duvar, ahşap çit, Kırağı Totemi (çevresini
  yavaşlatan buz aurası) ve Kor Totemi (ateş canavarlarının kor parçalarından
  yapılan, çevresindeki düşmanlara saniyede 10 hasar veren alev aurası) ve
  Kor Parçası'ndan yapılan 260px ışık yarıçaplı Kor Feneri yerleştirilebilir
  (`F` ile koy, `E` ile aç/geri al); totemler mini haritada halkayla görünür. Kırağı Bombası (`G`) kalabalığı yavaşlatır, Kırağı Totemi
  kalıcı alan yavaşlatması sağlar.
- **Yiyecek, ganimet ve iksirler** — Çilek çalılarından çilek topla, çilek
  yahnisi pişir; kamp ateşi yanında Balık Çorbası ve Kamp Ziyafeti gibi
  istasyon tarifleri yap. Canavarlardan düşen özlerle Rüzgar İksiri, Taş Deri
  İksiri, Kahraman İksiri ve Kor Parçası'ndan 20 saniye boyunca yakın dövüş
  hasarını %35 artıran Alev Yağı üret. Kum Hayaleti'nden düşen Çöl Camı ile Çöl
  Şerbeti hazırla; dünyada rastgele çıkan kırılabilir sandıkları parçalayarak
  nadir ganimet bul.
- **Balık tutma** — Olta üret, göl kenarında `G` ile oltayı at; balıkları
  yiyebilir ya da şiş yapabilirsin. Şanslı Balık daha çok can/enerji verir;
  nadir av şansı su gövdesine (göl/büyük göl/deniz), yağmura ve envanterdeki
  Tüy Yem'e göre artar (her avda 1 yem harcanır). Çok nadir Efsanevi Altın
  Sazan özel fanfar ve başarımla gelir.
- **Dükkan** — Başarımlardan ve canavarlardan kazandığın altınla `B` tuşuyla
  açılan dükkandan yemek, alet, yapı ve iksir satın al; fazla kaynaklarını
  aynı panelden altına sat.
- **İnşa ve depolama** — Taş duvar ve ahşap çit gibi katı yapılar yerleştir;
  sandıklara tek tıkla hepsini koy/al. Envanteri tek tuşla sırala.
- **Seviye unvanları ve savaş geri bildirimi** — Seviye atladıkça unvanın
  değişir, can/enerji tavanın yükselir; vuruşlarda hasar sayıları ve özel
  sesler görünür.
- **Hava durumu ve mini harita** — Sunucu yetkili açık/yağmur/kar döngüsü:
  yağmurda nadir balık şansı artar, yaratıklar daha zor fark eder, kamp ateşi
  zayıflar; karda görüş daha da düşer. Haritanın küçük özeti `M` tuşuyla
  açılıp kapanan mini haritadan gelir; yerdeki eşyalar, yerleştirilen yapı
  türleri, çadır doğuş halkası, düşmanlar ve oyuncunun yönü işaretlenir.
  Orta fare tuşuyla bırakılan işaretçi hem dünyada hem mini haritada
  arkadaşlarınla paylaşılır. Gece çöktüğünde, gün ağardığında ve canavar
  pencereleri açılıp kapanırken şerit bildirimi gelir.
- **Başarımlar, canavar günlüğü ve yardım** — `K` tuşu ya da duraklatma
  menüsünden başarımlar (kilitli hedeflerde ilerleme çubuğu/sayaç, sayfalama);
  `N` ile canavar günlüğü, panelde `Sekme` ile vahşi hayvanların biyom, saat
  penceresi, ganimet ve av sayılarını gösteren **Av Rehberi**; duraklatma
  menüsündeki "Nasıl Oynanır?" ile tüm kontroller. Dükkan, başarımlar,
  canavar günlüğü ve yardım panelleri fare
  tekerleğiyle sayfa sayfa gezilir.
- **Tamamen prosedürel ses** — Kuşlar, cırcır böcekleri, su, gündüz/gece
  melodisi ve tüm efektler Web Audio ile anlık üretilir; ses dosyası yoktur.

## Nasıl Oynanır

1. Menüden karakterini seç, adını gir ve **OYUNA GİR**'e bas.
2. **WASD** / ok tuşlarıyla hareket et, **Shift** ile koş.
3. Taşları **E** ile al; ağaç ve kütükleri basılı sol tıkla kes.
4. Düşmana veya başka bir oyuncuya tıklayarak saldır; elinde Taş Balyoz varsa
   hedefi geri iter, Buz Hançeri varsa yavaşlatır.
5. **I** ile envanteri aç, **Q** ile eşya bırak, envanterden üretim yap.
6. **F** ile seçili yiyecek/iksiri tüket ya da yerleştirilebilir eşyayı önüne koy;
   **E** ile aç/geri al, **G** ile de seçili yiyecek veya iksiri kullanabilirsin,
   **1-5** ile hotbar seç.
7. **B** dükkanı, **K** başarımları, **N** canavar günlüğünü, **M** mini
   haritayı, **Enter** ise sohbeti açar; orta fare tuşu haritada işaretçi
   bırakır. `/help` komutları listeler (`/who`, `/where`, `/top`, `/stats`,
   `/achievements`, `/roll` dahil).

### Kontroller

| Tuş | İşlev |
|---|---|
| WASD / Ok tuşları | Hareket |
| Sol Shift | Koş (enerji harcar) |
| Sol tık (basılı) | Ağaç / kütük kes |
| Sol tık | Yumruk / saldırı |
| E | Yerdeki eşyayı al; sandığı aç / yere konan nesneyi geri al |
| F | Seçili yiyecek/iksiri tüket veya eşyayı yere yerleştir |
| G | Seçili yiyecek / iksiri kullan |
| 1-5 | Hotbar slotu seç |
| I | Envanter / üretim |
| Q | Envanterden eşya bırak |
| B | Dükkan paneli |
| K | Başarımlar paneli |
| N | Canavar günlüğü (saat pencereleri, felsefeler, ganimetler) |
| Sekme (günlük açıkken) | Canavar Günlüğü ↔ Av Rehberi sekmesi |
| ← / → (günlük açıkken) | Önceki / sonraki sayfa |
| M | Mini haritayı göster / gizle |
| Orta fare | Haritada işaretçi bırak (dünya + mini harita) |
| `"` (tırnak) | Zamanı hızlandır (yönetici) |
| Enter | Sohbeti aç / mesaj gönder |
| ESC | Menü |

> Tüm tuşlar ve ses seviyeleri oyun içi **Ayarlar** panelinden değiştirilebilir.

## Çalıştırma

```bash
cd server
npm install
npm start          # http://localhost:12090
```

Sunucu kapalıysa istemci otomatik olarak **tek kişilik yerel moda** geçer.
Port `shared/settings.json` (`server` bölümü) dosyasından değiştirilebilir.

### Sunucu komutları

Sunucu terminalinden `/help`, `/op <isim>`, `/tp`, `/spawn`, `/time` gibi
komutlar çalıştırılır. `/reset-server` iki adımlı onayla (15 saniye içinde
tekrar yazılarak) dünyayı, kalıcı dünya verisini ve yetki listesini sıfırlar.

### Hesaplar ve veritabanı (opsiyonel)

Misafir olarak oynayabilir veya hesap oluşturabilirsin. PostgreSQL için:

```bash
cd server
npm i -D prisma && npm i @prisma/client
export DATABASE_URL="postgresql://kullanici:sifre@localhost:5432/mapex"
npx prisma migrate dev
npx prisma generate
```

Şema `server/prisma/schema.prisma` içindedir; `DATABASE_URL` yoksa sunucu
bellek deposuyla çalışır.

## Veri Odaklı Yapı

Oyun içeriği `shared/` altındaki JSON dosyalarından yönetilir:

| Dosya | İçerik |
|---|---|
| `world.json` | Nesneler, biyomlar (eski FieldsTile karoları 2x ölçekle), arazi, aydınlatma, nesne istatistikleri, arayüz, karakterler, menü arka planı |
| `creatures.json` | Animasyon kare aralıkları, savaş/hareket/enerji ayarları, yaratık türleri ve AI |
| `economy.json` | Başarımlar, deneyim/seviye ilerlemesi, dükkan ürün ve satış listeleri |
| `gameplay.json` | Üretim tarifleri, balıkçılık, etkinlik/bildirim metinleri, yardım paneli |
| `environment.json` | Gündüz/gece müzik notaları, yağmur/kar/gök gürültüsü ayarları |
| `settings.json` | Sunucu port/CORS/yaratık ayarları ve render ölçek ayarları |
| `worldRules.js` | İstemci+sunucu ortak kurallar: chunk tohumu, göl, biyom, spawn, çarpışma, doğuş noktası, toplama menzili, balık avı çarpanı, yavaşlatma/geri itme, başarım ilerlemesi |
| `commands.js` | Ortak komut kataloğu ve ayrıştırıcı |
| `adminSettings.json` | Yönetici ve engelli oyuncu listeleri (AdminStore tarafından yazılır) |

İstemci (`src/core/ObjectDefs.js`) ve sunucu (`server/game/GameData.js`) aynı
dosyaları okur; deterministik dünya kuralları ise tek kaynak olan
`shared/worldRules.js` üzerinden paylaşılır. Tek doğruluk kaynağı budur.

## Test

```bash
cd server
npm test              # birim + izole sunuculu tüm uçtan uca testler
npm run test:unit     # yalnızca sunucu gerektirmeyen testler
npm run test:e2e      # geçici portta sunucu başlatıp e2e kontrolleri
npm run build         # server/dist/bundle.js üretir (esbuild)
npm run test:auth     # hesap katmanı + HTTP uçları (sunucu açıkken)
npm run test:browser  # gerçek tarayıcı testleri
npm run test:http     # asset'lerin HTTP durumu (sunucu açıkken)
```

`npm test` kendi izole sunucusunu geçici bir portta ve geçici bir admin
kopyasıyla başlatır; `shared/adminSettings.json` dosyasına dokunmaz.
