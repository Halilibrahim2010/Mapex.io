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
  çiçekler, gaz lambaları.
- **Görev ve etkinlik sistemi** — İlk girişte kontrolleri anlatan, başlamak
  için yol gösteren üst şeritler; kalıcı görevler ve tamamlanınca kaybolan
  bildirimler.
- **Başarımlar** — Ağaç kesmek, canavar avlamak, 5 gün hayatta kalmak, üretim
  yapmak ve çok oyunculuda rakip devirmek gibi hedefler; altın ödülleri ve
  eğlenceli isimleriyle.
- **Yaratıklar** — Kırmızı Beyin sürüleri, Mor Canavar ve Ateş Canavarı;
  kendi davranış stilleri, hasar ve ödülleriyle gündüz/gece döngüsüne bağlı
  olarak ortaya çıkar.
- **Gündüz / gece döngüsü** — 1 oyun günü 15 gerçek dakikadır. Gece karanlık
  çöker; oyuncunun ışığı, gaz lambaları ve ateş böcekleri görünür olur.
- **Savaş ve enerji** — Sol tıkla yumruk at, Shift ile koş; enerji tükenince
  yavaşlarsın. Ölünce envanterinin yarısı yere düşer.
- **Toplama, envanter ve üretim** — 15 slotluk envanter, 5 slotluk hotbar ve
  tarifle eşya üretme. Kırılan nesnelerden düşen eşyaları herkes görebilir.
- **Türkçe sohbet** — Genel sohbet, özel mesaj (`#isim mesaj`) ve bahsetme
  (`@isim`); ayrıca sohbetten çalışan yönetici/kolaylaştırıcı komutları.
- **Çok oyunculu ve kalıcı dünya** — Sunucu yetkilidir: kesilen nesneler,
  yerdeki eşyalar, envanter, saat ve başarımlar sunucuda tutulur. Kayıtlı
  hesaplar için kalıcılık PostgreSQL/Prisma ile sağlanır; veritabanı yoksa
  sunucu bellek içi modda eksiksiz çalışır.
- **Seviye ve deneyim (XP)** — Ağaç kesmek, avlamak, üretim yapmak ve başarım
  açmak XP kazandırır; seviye atlayınca şerit bildirimi gelir.
- **Silahlar ve yapılar** — Taş balta, taş kılıç gibi silahlar hasarı artırır;
  kamp ateşi, meşale ve sandık gibi yerleştirilebilir nesneler ışık verir,
  oyuncuyu iyileştirir veya 15 slotluk ortak depolama sunar (`F` ile
  yerleştir, `E` ile aç/geri al).
- **Yiyecek, ganimet ve iksirler** — Çilek çalılarından çilek topla, çilek
  yahnisi pişir; canavarlardan düşen özlerle Rüzgar İksiri, Taş Deri İksiri ve
  Kahraman İksiri üret. Erzak sandıklarını kırarak rastgele ödüller bul.
- **Balık tutma** — Olta üret, göl kenarında `G` ile oltayı at; balıkları
  yiyebilir ya da şiş yapabilirsin. Şanslı Balık daha çok can/enerji verir.
- **Dükkan** — Başarımlardan ve canavarlardan kazandığın altınla `B` tuşuyla
  açılan dükkandan yemek, alet, yapı ve iksir satın al; fazla kaynaklarını
  aynı panelden altına sat.
- **İnşa ve depolama** — Taş duvar ve ahşap çit gibi katı yapılar yerleştir;
  sandıklara tek tıkla hepsini koy/al. Envanteri tek tuşla sırala.
- **Seviye unvanları ve savaş geri bildirimi** — Seviye atladıkça unvanın
  değişir, can/enerji tavanın yükselir; vuruşlarda hasar sayıları ve özel
  sesler görünür.
- **Hava durumu ve mini harita** — Yağmur ve gök gürültüsü yağış sisteminden,
  haritanın küçük özeti `M` tuşuyla açılıp kapanan mini haritadan gelir.
  Gece çöktüğünde ve gün ağardığında şerit bildirimi gelir.
- **Başarımlar paneli ve yardım** — `K` tuşu ya da duraklatma menüsünden
  başarımlar; duraklatma menüsündeki "Nasıl Oynanır?" ile tüm kontroller.
- **Tamamen prosedürel ses** — Kuşlar, cırcır böcekleri, su, gündüz/gece
  melodisi ve tüm efektler Web Audio ile anlık üretilir; ses dosyası yoktur.

## Nasıl Oynanır

1. Menüden karakterini seç, adını gir ve **OYUNA GİR**'e bas.
2. **WASD** / ok tuşlarıyla hareket et, **Shift** ile koş.
3. Taşları **E** ile al; ağaç ve kütükleri basılı sol tıkla kes.
4. Düşmana veya başka bir oyuncuya tıklayarak yumruk at.
5. **I** ile envanteri aç, **Q** ile eşya bırak, envanterden üretim yap.
6. **F** ile seçili yerleştirilebilir eşyayı önüne koy; **E** ile aç/geri al,
   **G** ile seçili yiyecek veya iksiri kullan, **1-5** ile hotbar seç.
7. **B** dükkanı, **K** başarımları, **M** mini haritayı, **Enter** ise sohbeti açar; `/help`
   komutları listeler (`/who`, `/where`, `/top`, `/stats`, `/achievements`,
   `/roll` dahil).

### Kontroller

| Tuş | İşlev |
|---|---|
| WASD / Ok tuşları | Hareket |
| Sol Shift | Koş (enerji harcar) |
| Sol tık (basılı) | Ağaç / kütük kes |
| Sol tık | Yumruk / saldırı |
| E | Yerdeki eşyayı al; sandığı aç / yere konan nesneyi geri al |
| F | Seçili eşyayı yere yerleştir |
| G | Seçili yiyecek / iksiri kullan |
| 1-5 | Hotbar slotu seç |
| I | Envanter / üretim |
| Q | Envanterden eşya bırak |
| B | Dükkan paneli |
| K | Başarımlar paneli |
| M | Mini haritayı göster / gizle |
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
Port `shared/serverSettings.json` dosyasından değiştirilebilir.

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
| `objectDefs.json` | Nesneler, nesne istatistikleri, aydınlatma, arayüz |
| `combatDefs.json` | Hareket, enerji, saldırı, parçacık ayarları |
| `enemiesDefs.json` | Yaratık türleri, doğma pencereleri, AI |
| `crafting.json` | Üretim tarifleri |
| `achievements.json` | Başarım isimleri, açıklamaları ve altın ödülleri |
| `eventsDefs.json` | Karşılama, ipucu ve bildirim metinleri |
| `audioDefs.json` | Gündüz/gece müzik notaları |
| `weatherDefs.json` | Yağmur, gök gürültüsü ve hava durumu ayarları |
| `progression.json` | Deneyim puanları, seviye eşiği, tavan bonusları, unvanlar |
| `helpDefs.json` | "Nasıl Oynanır?" paneli metinleri |
| `fishingDefs.json` | Balık tutma bekleme süresi, menzil ve av havuzu |
| `shopDefs.json` | Dükkan ürünleri, adetleri ve altın fiyatları |
| `commands.js` | Ortak komut kataloğu ve ayrıştırıcı |
| `adminSettings.json` | Yönetici ve engelli oyuncu listeleri |

İstemci (`src/core/ObjectDefs.js`) ve sunucu (`server/game/GameData.js`) aynı
dosyaları okur; tek doğruluk kaynağı budur.

## Test

```bash
cd server
npm test              # birim testleri ve başsız sunucu testleri
npm run test:auth     # hesap katmanı + HTTP uçları
npm run test:e2e      # sunucu açıkken uçtan uca kontroller
npm run test:browser  # gerçek tarayıcı testleri
npm run test:http     # asset'lerin HTTP durumu
```
